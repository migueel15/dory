package browser

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

var headlessTestSem = make(chan struct{}, 4)

func newHeadlessTestManager(t *testing.T, timeout time.Duration) (*Manager, context.Context) {
	t.Helper()
	if _, err := findChromium(); err != nil {
		t.Skip(err)
	}
	headlessTestSem <- struct{}{}
	m, ctx := newTestManager(t)
	profile := filepath.Join(t.TempDir(), "profile")
	m.Profile = profile
	ctx, cancel := context.WithTimeout(ctx, timeout)
	t.Cleanup(func() {
		defer func() { <-headlessTestSem }()
		cancel()
		m.mu.Lock()
		ch := m.chrome
		m.chrome = nil
		m.mu.Unlock()
		if ch != nil {
			// Let Chromium flush the profile before TempDir removes it.
			// The test context is already cancelled; shutdown needs its own deadline.
			shutdown, stop := context.WithTimeout(context.Background(), 5*time.Second)
			defer stop()
			_, _ = ch.conn.call(shutdown, "", "Browser.close", nil)
			select {
			case <-ch.done:
			case <-shutdown.Done():
				ch.stop()
				select {
				case <-ch.done:
				case <-time.After(5 * time.Second):
					t.Error("Chromium did not exit after forced shutdown")
				}
			}
		}

		// Chromium children can still write after stop. Retry only a non-empty
		// directory, before TempDir removes the parent.
		deadline := time.Now().Add(5 * time.Second)
		for {
			err := os.RemoveAll(profile)
			if err == nil {
				return
			}
			if !errors.Is(err, syscall.ENOTEMPTY) || time.Now().After(deadline) {
				t.Errorf("remove temporary Chromium profile %q: %v", profile, err)
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
	})
	return m, ctx
}

func TestHeadlessTab(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	page := `data:text/html,<title>Hola</title><button onclick="document.title='ok'">Pulsa</button><a href="about:blank" target="_blank">nueva</a>`
	if _, err := m.Open(ctx, "th", page, false); err != nil {
		t.Fatal(err)
	}
	png, err := m.Screenshot(ctx, "th", "", false)
	if err != nil || !bytes.HasPrefix(png, []byte("\x89PNG")) {
		t.Fatalf("screenshot: %v", err)
	}
	r, err := m.Read(ctx, "th", "")
	if err != nil || len(r.Elements) != 2 {
		t.Fatalf("read: %+v %v", r, err)
	}
	if err := m.Click(ctx, "th", "", 0, 0, "button", false); err != nil {
		t.Fatal(err)
	}
	if r, err = m.Read(ctx, "th", ""); err != nil {
		t.Fatal(err)
	}
	if r.Title != "ok" {
		t.Fatalf("title after click = %q", r.Title)
	}
	if err := m.Click(ctx, "th", "", 0, 0, "a", false); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		tabs, err := m.Tabs(ctx, "th")
		if err != nil {
			t.Fatal(err)
		}
		if len(tabs) == 2 {
			break
		}
		if len(tabs) > 2 || time.Now().After(deadline) {
			t.Fatalf("target=_blank should open a tab, got %d", len(tabs))
		}
		time.Sleep(20 * time.Millisecond)
	}
	m.SetUserControl("th", true)
	if err := m.Key(ctx, "th", "", "Enter"); err != ErrUserControl {
		t.Fatalf("user control: %v", err)
	}
}
