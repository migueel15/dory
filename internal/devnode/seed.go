//go:build linux

package devnode

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

const (
	SeedAuto  = "auto"
	SeedCopy  = "copy"
	SeedDemo  = "demo"
	SeedEmpty = "empty"

	DefaultSeedProjects = 5
	DefaultSeedThreads  = 10
)

type seedResult struct {
	Seed     string
	Projects int64
	Tasks    int64
	Threads  int64
	Messages int64
	Size     int64
	Duration time.Duration
}

func validSeedMode(mode string) bool {
	return mode == SeedCopy || mode == SeedDemo || mode == SeedEmpty
}

func seedSourceDir() (string, error) {
	if dir := strings.TrimSpace(os.Getenv("DORY_DEV_SOURCE")); dir != "" {
		return filepath.Abs(dir)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".dory", "data"), nil
}

// SeedInstance seeds a stopped instance, taking the same lock as the supervisor.
func SeedInstance(ctx context.Context, dataDir, mode string, projects, threads int, errOut io.Writer) error {
	if !validSeedMode(mode) {
		return fmt.Errorf("semilla desconocida: %s", mode)
	}
	if projects <= 0 || threads <= 0 {
		return errors.New("--projects y --threads deben ser mayores que 0")
	}
	if errOut == nil {
		errOut = io.Discard
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}
	_ = os.Chmod(dataDir, 0o700)
	lock, ok, err := acquireLock(dataDir)
	if err != nil {
		return err
	}
	if !ok {
		return errors.New("la instancia está en marcha; detenla antes de sembrar")
	}
	defer releaseLock(lock)
	result, err := seedWithLock(ctx, dataDir, mode, projects, threads, errOut)
	if err != nil {
		return err
	}
	inst, err := LoadInstance(dataDir)
	if err == nil {
		inst.Seed = result.Seed
		inst.WebPort = 0
		if err := SaveInstance(dataDir, inst); err != nil {
			return err
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	return nil
}

// seedWithLock replaces the data of an instance whose lock is already held.
func seedWithLock(ctx context.Context, dataDir, mode string, projects, threads int, errOut io.Writer) (seedResult, error) {
	if errOut == nil {
		errOut = io.Discard
	}
	if !validSeedMode(mode) {
		return seedResult{}, fmt.Errorf("semilla desconocida: %s", mode)
	}
	if projects <= 0 {
		projects = DefaultSeedProjects
	}
	if threads <= 0 {
		threads = DefaultSeedThreads
	}
	start := time.Now()
	stage := dataDir + ".seeding"
	if err := os.RemoveAll(stage); err != nil {
		return seedResult{}, err
	}
	if err := os.MkdirAll(stage, 0o700); err != nil {
		return seedResult{}, err
	}
	defer func() {
		_ = os.RemoveAll(stage)
	}()

	dbPath := filepath.Join(stage, "dory.db")
	db, err := localdb.Open(ctx, dbPath)
	if err != nil {
		return seedResult{}, err
	}
	log, err := oplog.Open(ctx, db)
	if err != nil {
		db.Close()
		return seedResult{}, err
	}
	result := seedResult{Seed: mode}
	var outcome copyOutcome
	sourceDir := ""
	switch mode {
	case SeedEmpty:
		// Already migrated and empty.
	case SeedDemo:
		outcome, err = seedDemo(ctx, log, stage, dataDir)
		if err != nil {
			db.Close()
			return seedResult{}, err
		}
		result.Seed = outcome.Used
		result.Projects = outcome.Projects
		result.Tasks = outcome.Tasks
		result.Threads = outcome.Threads
	case SeedCopy:
		sourceDir, err = seedSourceDir()
		if err != nil {
			db.Close()
			return seedResult{}, err
		}
		sourceDB := filepath.Join(sourceDir, "dory.db")
		if _, statErr := os.Stat(sourceDB); statErr != nil {
			if !os.IsNotExist(statErr) {
				db.Close()
				return seedResult{}, statErr
			}
			fmt.Fprintf(errOut, "aviso: no existe %s; se usan datos ficticios\n", sourceDB)
			outcome, err = seedDemo(ctx, log, stage, dataDir)
			if err != nil {
				db.Close()
				return seedResult{}, err
			}
			result.Seed = outcome.Used
			result.Projects = outcome.Projects
			result.Tasks = outcome.Tasks
			result.Threads = outcome.Threads
		} else {
			outcome, err = copySeedDatabase(ctx, db, log, sourceDir, stage, dataDir, projects, threads, errOut)
			if err != nil {
				db.Close()
				return seedResult{}, err
			}
		}
		result.Seed = outcome.Used
		result.Projects = outcome.Projects
		result.Tasks = outcome.Tasks
		result.Threads = outcome.Threads
	}
	// Titles use the node setting of new threads; branches and ideas read title-model.
	seedValues := map[string]string{
		"title-model": `{"provider":"replay","model":"titulo"}`,
		"settings":    `{"threads":{"title_model":{"provider":"replay","model":"titulo"}}}`,
	}
	for key, value := range seedValues {
		if _, err := db.ExecContext(ctx, `INSERT INTO node_kv(key, value, updated_at) VALUES (?, ?, ?)
			ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
			key, value, time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
			db.Close()
			return seedResult{}, err
		}
	}
	if err := db.Close(); err != nil {
		return seedResult{}, err
	}

	for _, name := range []string{"attachments", "blobs", "scratch", "whiteboard-previews"} {
		if err := os.MkdirAll(filepath.Join(stage, name), 0o700); err != nil {
			return seedResult{}, err
		}
	}
	if mode == SeedCopy && result.Seed == SeedCopy {
		if err := copySeedFiles(sourceDir, stage, outcome.ThreadIDs); err != nil {
			return seedResult{}, err
		}
	}
	result.Messages = outcome.Messages
	result.Size = dirSize(stage)
	result.Duration = time.Since(start)
	if err := swapSeed(stage, dataDir); err != nil {
		return seedResult{}, err
	}
	fmt.Fprintf(errOut, "semilla %s: %d proyectos, %d tareas, %d hilos, %d mensajes, %s, %s\n",
		result.Seed, result.Projects, result.Tasks, result.Threads, result.Messages,
		formatBytes(result.Size), result.Duration.Round(time.Millisecond))
	return result, nil
}

func swapSeed(stage, dataDir string) error {
	for _, pattern := range []string{"dory.db", "dory.db-*"} {
		matches, _ := filepath.Glob(filepath.Join(dataDir, pattern))
		for _, path := range matches {
			if err := os.RemoveAll(path); err != nil {
				return err
			}
		}
	}
	for _, pattern := range []string{"dory.db", "dory.db-*"} {
		matches, _ := filepath.Glob(filepath.Join(stage, pattern))
		for _, path := range matches {
			if err := os.Rename(path, filepath.Join(dataDir, filepath.Base(path))); err != nil {
				return err
			}
		}
	}
	for _, name := range []string{"attachments", "blobs", "scratch", "whiteboard-previews"} {
		dest := filepath.Join(dataDir, name)
		if err := os.RemoveAll(dest); err != nil {
			return err
		}
		if err := os.Rename(filepath.Join(stage, name), dest); err != nil {
			return err
		}
	}
	if err := os.Remove(filepath.Join(dataDir, "credentials.json")); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func dirSize(root string) int64 {
	var total int64
	_ = filepath.WalkDir(root, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if entry.Type().IsRegular() {
			if info, err := entry.Info(); err == nil {
				total += info.Size()
			}
		}
		return nil
	})
	return total
}

func formatBytes(n int64) string {
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for value := n / unit; value >= unit; value /= unit {
		div *= unit
		exp++
	}
	units := "KMGTPE"
	return fmt.Sprintf("%.1f %ciB", float64(n)/float64(div), units[exp])
}
