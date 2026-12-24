package devnode

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// LogOptions filters the lines of an instance log.
type LogOptions struct {
	Since time.Duration
	Grep  string
	Lines int
}

func processLogLine(line string, hasSince bool, cutoff time.Time, re *regexp.Regexp, add func(string)) {
	processLogLineMode(line, hasSince, cutoff, re, false, add)
}

func processLogLineMode(line string, hasSince bool, cutoff time.Time, re *regexp.Regexp, allowUntimed bool, add func(string)) {
	if hasSince {
		tsField, _, ok := strings.Cut(line, " ")
		if ok {
			ts, err := time.Parse(time.RFC3339, tsField)
			if err == nil {
				if ts.Before(cutoff) {
					return
				}
			} else if !allowUntimed {
				return
			}
		} else if !allowUntimed {
			return
		}
	}
	if re != nil && !re.MatchString(line) {
		return
	}
	add(line)
}

func readLogFile(path string, process func(string)) (bool, error) {
	f, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			return false, nil
		}
		return false, err
	}
	defer f.Close()
	reader := bufio.NewReaderSize(f, 64*1024)
	for {
		line, err := reader.ReadString('\n')
		if len(line) > 0 {
			line = strings.TrimSuffix(line, "\n")
			line = strings.TrimSuffix(line, "\r")
			process(line)
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				return true, nil
			}
			return true, err
		}
	}
}

// ReadLogs prints the last matching lines of a log stream, including the
// rotated .1 file.
func ReadLogs(dataDir, stream string, opts LogOptions, out io.Writer, now time.Time) error {
	files := map[string]string{
		"core":      "core.log",
		"web":       "web.log",
		"web-build": "web-build.log",
		"emulator":  "emulator.log",
	}
	name, ok := files[stream]
	if !ok {
		return fmt.Errorf("registro desconocido: %s (usa core, web, web-build o emulator)", stream)
	}
	if opts.Since < 0 {
		return errors.New("--since no puede ser negativo")
	}
	if opts.Lines < 0 {
		return errors.New("--lines no puede ser negativo")
	}
	limit := opts.Lines
	if limit == 0 {
		limit = 100
	}
	var re *regexp.Regexp
	if opts.Grep != "" {
		var err error
		re, err = regexp.Compile(opts.Grep)
		if err != nil {
			return fmt.Errorf("expresión regular inválida: %w", err)
		}
	}
	cutoff := now.Add(-opts.Since)
	hasSince := opts.Since > 0

	ring := make([]string, 0, limit)
	next := 0
	add := func(line string) {
		if len(ring) < limit {
			ring = append(ring, line)
			return
		}
		ring[next] = line
		next = (next + 1) % limit
	}

	base := filepath.Join(dataDir, "logs", name)
	found := false
	allowUntimed := stream == "emulator"
	for _, path := range []string{base + ".1", base} {
		ok, err := readLogFile(path, func(line string) {
			processLogLineMode(line, hasSince, cutoff, re, allowUntimed, add)
		})
		if err != nil {
			return fmt.Errorf("leer %s: %w", path, err)
		}
		if ok {
			found = true
		}
	}
	if !found {
		return fmt.Errorf("no existen los registros de %s en %s", stream, base)
	}
	if len(ring) == 0 {
		return nil
	}
	if len(ring) < limit {
		for _, line := range ring {
			fmt.Fprintln(out, line)
		}
		return nil
	}
	for i := 0; i < len(ring); i++ {
		fmt.Fprintln(out, ring[(next+i)%len(ring)])
	}
	return nil
}
