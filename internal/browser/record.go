package browser

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/i18n"
)

//go:embed record.js
var recordJS string

const (
	defaultRecordSeconds = 60
	maxRecordSeconds     = 120
	maxRecordBytes       = 24 << 20
)

// RecordOptions is how RecordStart starts recording an internal page.
type RecordOptions struct {
	TabID      string
	Target     string
	MaxSeconds int
}

// RecordResult is the finished WebM of a recording.
type RecordResult struct {
	Video     []byte
	Seconds   float64
	Bytes     int
	Truncated bool
	Frames    int
}

// recording is one recording of an internal page. The canvas and
// MediaRecorder run in an auxiliary page outside the thread's tabs.
type recording struct {
	tabID, thread string
	target        Target
	ch            *chrome
	aux           *session
	width, height int
	maxSeconds    int
	startedAt     time.Time
	frames        chan string
	stopFeed      chan struct{}
	feedDone      chan struct{}
	stopWatch     chan struct{}
	finishOnce    sync.Once
	finishErr     error
	result        *RecordResult

	mu          sync.Mutex
	closed      bool
	closing     bool
	truncated   bool
	framesDrawn int
}

// RecordStart begins a WebM recording of an internal page.
func (m *Manager) RecordStart(ctx context.Context, threadID string, opts RecordOptions) error {
	p, err := m.resolvePage(ctx, threadID, opts.TabID, opts.Target, true)
	if err != nil {
		return err
	}
	if !p.internal {
		return fmt.Errorf(i18n.Text("browser.solo_paginas_internas"), "browser_record_start")
	}
	maxSeconds := opts.MaxSeconds
	if maxSeconds <= 0 {
		maxSeconds = defaultRecordSeconds
	}
	if maxSeconds > maxRecordSeconds {
		maxSeconds = maxRecordSeconds
	}
	m.mu.Lock()
	if p.rec != nil && !p.recording {
		m.mu.Unlock()
		return errors.New(i18n.Text("browser.grabacion_sin_recoger"))
	}
	if p.recording || p.rec != nil {
		m.mu.Unlock()
		return errors.New(i18n.Text("browser.grabacion_en_marcha"))
	}
	p.recording = true
	ch := m.chrome
	width, height := p.width, p.height
	m.mu.Unlock()
	if width <= 0 {
		width = 1920
	}
	if height <= 0 {
		height = 1080
	}
	r := &recording{
		tabID: p.tab, thread: p.thread, target: p.target, ch: ch,
		width: width, height: height, maxSeconds: maxSeconds,
		frames: make(chan string, 4), stopFeed: make(chan struct{}), feedDone: make(chan struct{}),
		stopWatch: make(chan struct{}),
	}
	feedStarted := false
	abort := func() {
		if feedStarted {
			close(r.stopFeed)
			<-r.feedDone
			feedStarted = false
		}
		if r.aux != nil {
			r.aux.Close()
			r.aux = nil
		}
		m.mu.Lock()
		if p.rec == r || p.rec == nil {
			p.rec = nil
			p.recording = false
		}
		m.mu.Unlock()
		cctx, cancel := context.WithTimeout(context.Background(), timeoutShort)
		defer cancel()
		p.target.Call(cctx, "Page.stopScreencast", nil)
		p.target.Call(cctx, "Emulation.setFocusEmulationEnabled", map[string]any{"enabled": false})
	}
	if ch == nil || !ch.alive() {
		abort()
		return errors.New(i18n.Text("browser.grabacion_no_iniciada"))
	}
	aux, err := ch.newPage(ctx, "", "", nil)
	if err != nil {
		abort()
		return err
	}
	r.aux = aux
	if _, err := aux.Call(ctx, "Emulation.setFocusEmulationEnabled", map[string]any{"enabled": true}); err != nil {
		abort()
		return err
	}
	if _, err := p.target.Call(ctx, "Emulation.setFocusEmulationEnabled", map[string]any{"enabled": true}); err != nil {
		abort()
		return err
	}
	if err := evaluate(ctx, aux, recordJS, nil); err != nil {
		abort()
		return err
	}
	var started bool
	if err := evaluate(ctx, aux, fmt.Sprintf("window.__doryRec.start(%d, %d)", width, height), &started); err != nil {
		abort()
		return err
	}
	if !started {
		abort()
		return errors.New(i18n.Text("browser.grabacion_no_iniciada"))
	}
	if _, err := p.target.Call(ctx, "Page.startScreencast", map[string]any{
		"format": "jpeg", "quality": 85, "maxWidth": width, "maxHeight": height, "everyNthFrame": 1,
	}); err != nil {
		abort()
		return err
	}
	raw, err := p.target.Call(ctx, "Page.captureScreenshot", map[string]any{"format": "jpeg", "quality": 85})
	if err != nil {
		abort()
		return err
	}
	var shot struct {
		Data string `json:"data"`
	}
	if err := json.Unmarshal(raw, &shot); err != nil {
		abort()
		return err
	}
	// Do not expose a recording that can be stopped before its first draw.
	if err := r.draw(ctx, shot.Data); err != nil {
		abort()
		return err
	}
	evaluate(ctx, p.target, `clearTimeout(window.__doryCursor)`, nil)
	r.startedAt = time.Now()
	go r.feed()
	feedStarted = true
	m.mu.Lock()
	alive := p.internal && m.internal[p.tab] == p
	if alive {
		p.rec = r
	} else if p.rec == nil {
		p.recording = false
	}
	m.mu.Unlock()
	if !alive {
		abort()
		return fmt.Errorf(i18n.Text("browser.no_existe_pestana_este"), p.tab)
	}
	go m.watchRecording(p, r)
	return nil
}

// RecordStop stops a recording and returns its WebM, including one that ended
// on its own by time or size.
func (m *Manager) RecordStop(ctx context.Context, threadID, tabID, target string) (RecordResult, error) {
	p, err := m.resolvePage(ctx, threadID, tabID, target, true)
	if err != nil {
		return RecordResult{}, err
	}
	m.mu.Lock()
	r := p.rec
	m.mu.Unlock()
	if r == nil {
		return RecordResult{}, errors.New(i18n.Text("browser.sin_grabacion"))
	}
	m.finishRecording(p, r)
	if r.finishErr != nil {
		m.clearRecording(p, r)
		return RecordResult{}, r.finishErr
	}
	m.mu.Lock()
	if p.rec != r || r.result == nil {
		m.mu.Unlock()
		m.clearRecording(p, r)
		return RecordResult{}, errors.New(i18n.Text("browser.sin_grabacion"))
	}
	p.rec = nil
	p.recording = false
	res := *r.result
	m.mu.Unlock()
	return res, nil
}

func (r *recording) enqueue(data string) {
	if data == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return
	}
	select {
	case r.frames <- data:
	default:
		select {
		case <-r.frames:
		default:
		}
		select {
		case r.frames <- data:
		default:
		}
	}
}

func (r *recording) draw(ctx context.Context, data string) error {
	var ok bool
	if data != "" {
		if err := evaluate(ctx, r.aux, fmt.Sprintf("window.__doryRec.push(%q)", data), &ok); err != nil {
			return err
		}
	}
	if !ok {
		return errors.New(i18n.Text("browser.grabacion_vacia"))
	}
	r.mu.Lock()
	r.framesDrawn++
	r.mu.Unlock()
	return nil
}

// feed draws frames in the auxiliary page, one at a time.
func (r *recording) feed() {
	defer close(r.feedDone)
	push := func(data string) {
		ctx, cancel := context.WithTimeout(context.Background(), timeoutShort)
		defer cancel()
		_ = r.draw(ctx, data)
	}
	for {
		select {
		case data := <-r.frames:
			push(data)
		case <-r.stopFeed:
			for {
				select {
				case data := <-r.frames:
					push(data)
				default:
					return
				}
			}
		}
	}
}

// watchRecording cuts the recording when it reaches its time or size limit,
// and releases it if Chromium goes away.
func (m *Manager) watchRecording(p *page, r *recording) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.stopWatch:
			return
		case <-ticker.C:
			if !r.ch.alive() {
				r.mu.Lock()
				r.closing = true
				r.mu.Unlock()
				m.finishRecording(p, r)
				m.clearRecording(p, r)
				return
			}
			if time.Since(r.startedAt) >= time.Duration(r.maxSeconds)*time.Second {
				r.mu.Lock()
				r.truncated = true
				r.mu.Unlock()
				m.finishRecording(p, r)
				return
			}
			ctx, cancel := context.WithTimeout(context.Background(), timeoutShort)
			var size int
			err := evaluate(ctx, r.aux, "window.__doryRec.size()", &size)
			cancel()
			if err == nil && size >= maxRecordBytes {
				r.mu.Lock()
				r.truncated = true
				r.mu.Unlock()
				m.finishRecording(p, r)
				return
			}
		}
	}
}

// finishRecording stops the screencast and the auxiliary page once, whatever
// the trigger, so a concurrent stop never closes twice or loses the video.
func (m *Manager) finishRecording(p *page, r *recording) {
	r.finishOnce.Do(func() {
		close(r.stopWatch)
		r.mu.Lock()
		r.closed = true
		closing := r.closing
		r.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		p.target.Call(ctx, "Page.stopScreencast", nil)
		close(r.stopFeed)
		<-r.feedDone
		var (
			data    []byte
			elapsed float64
			err     error
		)
		if closing {
			r.aux.Close()
		} else {
			elapsed = time.Since(r.startedAt).Seconds()
			var b64 string
			err = evaluate(ctx, r.aux, "window.__doryRec.stop()", &b64)
			r.aux.Close()
			if err == nil {
				data, err = base64.StdEncoding.DecodeString(b64)
			}
			if err == nil && len(data) == 0 {
				err = errors.New(i18n.Text("browser.grabacion_vacia"))
			}
			if err == nil {
				data = remuxWebM(ctx, data)
				r.mu.Lock()
				truncated := r.truncated
				frames := r.framesDrawn
				r.mu.Unlock()
				r.result = &RecordResult{
					Video: data, Seconds: math.Round(elapsed*100) / 100,
					Bytes: len(data), Truncated: truncated, Frames: frames,
				}
			}
		}
		m.mu.Lock()
		if p.rec == r {
			p.recording = false
			p.used = time.Now()
		}
		m.mu.Unlock()
		m.restoreRecordingPage(ctx, p)
		if err != nil {
			r.finishErr = err
			m.clearRecording(p, r)
		}
	})
}

func (m *Manager) restoreRecordingPage(ctx context.Context, p *page) {
	p.target.Call(ctx, "Emulation.setFocusEmulationEnabled", map[string]any{"enabled": false})
	evaluate(ctx, p.target, `(() => {
  document.querySelectorAll(".dory-click-ring").forEach(e => e.remove());
  const c = document.getElementById("__dory_agent_cursor");
  if (c) {
    clearTimeout(window.__doryCursor);
    window.__doryCursor = setTimeout(() => { c.style.opacity = "0"; }, 4000);
  }
})()`, nil)
}

func (m *Manager) clearRecording(p *page, r *recording) {
	m.mu.Lock()
	if p.rec == r {
		p.rec = nil
		p.recording = false
	}
	m.mu.Unlock()
}

// dropRecording releases the recording of a page that closes or is forgotten.
func (m *Manager) dropRecording(p *page) {
	m.mu.Lock()
	r := p.rec
	if r != nil {
		r.mu.Lock()
		r.closing = true
		r.mu.Unlock()
	}
	m.mu.Unlock()
	if r != nil {
		m.finishRecording(p, r)
		m.clearRecording(p, r)
	}
}

// remuxWebM rewrites the WebM with ffmpeg when it is available so players
// know its duration; on any failure the original bytes stay.
func remuxWebM(ctx context.Context, data []byte) []byte {
	bin, err := exec.LookPath("ffmpeg")
	if err != nil {
		return data
	}
	dir, err := os.MkdirTemp("", "dory-record-")
	if err != nil {
		return data
	}
	defer os.RemoveAll(dir)
	in := filepath.Join(dir, "in.webm")
	out := filepath.Join(dir, "out.webm")
	if os.WriteFile(in, data, 0o600) != nil {
		return data
	}
	cmd := cmdexec.CommandContext(ctx, bin, "-y", "-i", in, "-c", "copy", out)
	if cmd.Run() != nil {
		return data
	}
	remuxed, err := os.ReadFile(out)
	if err != nil || !bytes.HasPrefix(remuxed, []byte{0x1a, 0x45, 0xdf, 0xa3}) {
		return data
	}
	return remuxed
}

// clickPulse draws a short ring where the agent clicks while recording.
func (m *Manager) clickPulse(ctx context.Context, p *page, x, y float64) {
	m.mu.Lock()
	recording := p.recording
	m.mu.Unlock()
	if !recording {
		return
	}
	js := fmt.Sprintf(`(() => {
  const c = document.createElement("div");
  c.className = "dory-click-ring";
  c.style.cssText = "position:fixed;left:%fpx;top:%fpx;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%%;border:2px solid #5e6ad2;background:rgba(94,106,210,.25);z-index:2147483646;pointer-events:none;transition:opacity .4s,transform .4s";
  c.style.transform = "scale(.4)";
  document.documentElement.appendChild(c);
  requestAnimationFrame(() => { c.style.transform = "scale(1)"; c.style.opacity = "0"; });
  setTimeout(() => c.remove(), 400);
})()`, x, y)
	evaluate(ctx, p.target, js, nil)
}
