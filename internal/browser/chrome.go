package browser

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/i18n"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

// ErrNoChromium tells the agent that this node cannot run a browser.
var ErrNoChromium = apperr.New(apperr.NoChromium, "no Chromium on this node: install chromium (or google-chrome) or set DORY_CHROMIUM to its path")

var devtoolsLine = regexp.MustCompile(`DevTools listening on (ws://\S+)`)

// findChromium returns the browser binary of this node.
func findChromium() (string, error) {
	if p := os.Getenv("DORY_CHROMIUM"); p != "" {
		return p, nil
	}
	for _, name := range []string{"chromium", "chromium-browser", "google-chrome-stable", "google-chrome", "chrome"} {
		if p, err := exec.LookPath(name); err == nil {
			return p, nil
		}
	}
	for _, p := range append(windowsChromium(), macChromium()...) {
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p, nil
		}
	}
	return "", ErrNoChromium
}

// windowsChromium lists where the Windows installers of Chrome, Chromium,
// Edge and Brave put the browser, as none of them adds it to PATH.
func windowsChromium() []string {
	if runtime.GOOS != "windows" {
		return nil
	}
	var out []string
	for _, root := range []string{os.Getenv("ProgramFiles"), os.Getenv("ProgramFiles(x86)"), os.Getenv("LOCALAPPDATA")} {
		if root == "" {
			continue
		}
		for _, rel := range []string{`Google\Chrome\Application\chrome.exe`, `Chromium\Application\chrome.exe`,
			`Microsoft\Edge\Application\msedge.exe`, `BraveSoftware\Brave-Browser\Application\brave.exe`} {
			out = append(out, filepath.Join(root, rel))
		}
	}
	return out
}

// macChromium lists where the macOS installers of Chrome, Chromium, Edge and
// Brave put the browser, as none of them adds it to PATH.
func macChromium() []string {
	if runtime.GOOS != "darwin" {
		return nil
	}
	roots := []string{"/Applications"}
	if home, err := os.UserHomeDir(); err == nil {
		roots = append(roots, filepath.Join(home, "Applications"))
	}
	var out []string
	for _, root := range roots {
		for _, rel := range []string{
			"Google Chrome.app/Contents/MacOS/Google Chrome",
			"Chromium.app/Contents/MacOS/Chromium",
			"Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
			"Brave Browser.app/Contents/MacOS/Brave Browser",
		} {
			out = append(out, filepath.Join(root, rel))
		}
	}
	return out
}

// chrome is the headless Chromium of the node. It starts on demand with a
// persistent profile, so cookies are shared by every thread and survive.
type chrome struct {
	done <-chan struct{}
	cmd  *exec.Cmd
	conn *conn
}

func startChrome(profile string, onEvent EventFunc) (*chrome, error) {
	bin, err := findChromium()
	if err == ErrNoChromium {
		bin, err = downloadShell(profile)
	}
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(profile, 0o700); err != nil {
		return nil, err
	}
	// A cold start on a loaded machine can stall once; a second launch with
	// the same profile usually starts at once.
	cmd, url, err := launchChrome(bin, profile)
	if err != nil {
		cmd, url, err = launchChrome(bin, profile)
	}
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	c, err := dialCDP(ctx, url)
	if err != nil {
		_ = cmdexec.KillTree(cmd.Process)
		_ = cmd.Wait()
		return nil, err
	}
	c.on("", onEvent)
	done := make(chan struct{})
	go func() { cmd.Wait(); close(done); c.close() }()
	if _, err := c.call(ctx, "", "Target.setDiscoverTargets", map[string]bool{"discover": true}); err != nil {
		c.close()
		_ = cmdexec.KillTree(cmd.Process)
		return nil, err
	}
	return &chrome{cmd: cmd, conn: c, done: done}, nil
}

// launchChrome starts Chromium and waits for its DevTools URL. On failure the
// error carries the last lines Chromium wrote, which explain the cause.
func launchChrome(bin, profile string) (*exec.Cmd, string, error) {
	cmd := cmdexec.Command(bin, "--headless=new", "--remote-debugging-port=0", "--user-data-dir="+profile,
		"--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars", "--mute-audio",
		"--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--window-size=1280,800",
		// Without a screen Chromium reports no mouse (hover: none, pointer: none)
		// and pages turn their hover styles off: declare a hovering, fine pointer.
		"--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
		// A sideways swipe of a touch page belongs to the page, not to history.
		"--disable-features=OverscrollHistoryNavigation",
		"about:blank")
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return nil, "", err
	}
	if err := cmd.Start(); err != nil {
		return nil, "", fmt.Errorf("arrancar Chromium: %w", err)
	}
	found := make(chan string, 1)
	var mu sync.Mutex
	var tail []string
	go func() {
		sc := bufio.NewScanner(stderr)
		for sc.Scan() {
			line := sc.Text()
			if m := devtoolsLine.FindStringSubmatch(line); m != nil {
				select {
				case found <- m[1]:
				default:
				}
				continue
			}
			mu.Lock()
			if tail = append(tail, line); len(tail) > 5 {
				tail = tail[1:]
			}
			mu.Unlock()
		}
	}()
	select {
	case url := <-found:
		return cmd, url, nil
	case <-time.After(20 * time.Second):
		_ = cmdexec.KillTree(cmd.Process)
		_ = cmd.Wait()
		mu.Lock()
		defer mu.Unlock()
		return nil, "", fmt.Errorf(i18n.Text("browser.chromium_no_abrio_puerto"), strings.Join(tail, " | "))
	}
}

func (ch *chrome) alive() bool {
	select {
	case <-ch.conn.done:
		return false
	default:
		return true
	}
}

// newPage opens a page, or attaches to targetID when the page already exists
// (a window opened by another page).
func (ch *chrome) newPage(ctx context.Context, url, targetID string, onEvent EventFunc) (*session, error) {
	if targetID == "" {
		// Each page gets its own window: tabs sharing one hide each other, and a
		// hidden page paints no frames, so its mouse events never return.
		raw, err := ch.conn.call(ctx, "", "Target.createTarget", map[string]any{"url": "about:blank", "newWindow": true})
		if err != nil {
			return nil, err
		}
		var r struct {
			TargetID string `json:"targetId"`
		}
		json.Unmarshal(raw, &r)
		targetID = r.TargetID
	}
	raw, err := ch.conn.call(ctx, "", "Target.attachToTarget", map[string]any{"targetId": targetID, "flatten": true})
	if err != nil {
		return nil, err
	}
	var r struct {
		SessionID string `json:"sessionId"`
	}
	json.Unmarshal(raw, &r)
	s := &session{c: ch.conn, id: r.SessionID, targetID: targetID}
	ch.conn.on(s.id, onEvent)
	if url != "" {
		if _, err := s.Call(ctx, "Page.navigate", map[string]string{"url": url}); err != nil {
			s.Close()
			return nil, err
		}
	}
	return s, nil
}

func (ch *chrome) stop() {
	ch.conn.close()
	if ch.cmd.Process != nil {
		_ = cmdexec.KillTree(ch.cmd.Process)
	}
}
