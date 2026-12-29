package devnode

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type fileStamp struct {
	size    int64
	modTime int64
}

// watchSources polls Go source files under root every interval and calls
// changed once after settle passes without further changes. It blocks until
// ctx is canceled.
func watchSources(ctx context.Context, root string, every, settle time.Duration, changed func()) {
	if every <= 0 {
		every = time.Second
	}
	prev := snapshotSources(root)
	ticker := time.NewTicker(every)
	defer ticker.Stop()

	var timer *time.Timer
	var timerCh <-chan time.Time
	stopTimer := func() {
		if timer != nil {
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			timer = nil
			timerCh = nil
		}
	}
	defer stopTimer()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			curr := snapshotSources(root)
			if stampsEqual(prev, curr) {
				continue
			}
			prev = curr
			if settle <= 0 {
				if changed != nil {
					changed()
				}
				continue
			}
			if timer != nil {
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				timer.Reset(settle)
			} else {
				timer = time.NewTimer(settle)
			}
			timerCh = timer.C
		case <-timerCh:
			timer = nil
			timerCh = nil
			if changed != nil {
				changed()
			}
		}
	}
}

func snapshotSources(root string) map[string]fileStamp {
	stamps := make(map[string]fileStamp)

	for _, name := range []string{"go.mod", "go.sum"} {
		info, err := os.Stat(filepath.Join(root, name))
		if err == nil && !info.IsDir() {
			stamps[name] = fileStamp{size: info.Size(), modTime: info.ModTime().UnixNano()}
		}
	}

	if entries, err := os.ReadDir(filepath.Join(root, "web")); err == nil {
		for _, entry := range entries {
			if entry.IsDir() {
				continue
			}
			name := entry.Name()
			if !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
				continue
			}
			info, err := entry.Info()
			if err != nil {
				continue
			}
			stamps["web/"+name] = fileStamp{size: info.Size(), modTime: info.ModTime().UnixNano()}
		}
	}

	for _, dir := range []string{"cmd", "internal"} {
		base := filepath.Join(root, dir)
		_ = filepath.WalkDir(base, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			rel, err := filepath.Rel(root, path)
			if err != nil {
				return nil
			}
			rel = filepath.ToSlash(rel)
			if d.IsDir() {
				if rel == "internal/devnode" || rel == "cmd/dory-dev" || d.Name() == "node_modules" || d.Name() == "tmp" {
					return filepath.SkipDir
				}
				return nil
			}
			name := d.Name()
			if !isWatchedExt(name) || strings.HasSuffix(name, "_test.go") {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				return nil
			}
			stamps[rel] = fileStamp{size: info.Size(), modTime: info.ModTime().UnixNano()}
			return nil
		})
	}

	return stamps
}

func isWatchedExt(name string) bool {
	switch filepath.Ext(name) {
	case ".go", ".sql", ".json":
		return true
	default:
		return false
	}
}

func stampsEqual(a, b map[string]fileStamp) bool {
	if len(a) != len(b) {
		return false
	}
	for k, va := range a {
		if vb, ok := b[k]; !ok || va != vb {
			return false
		}
	}
	return true
}
