package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

func threadEnv() (apiURL, threadID, token string, err error) {
	apiURL = strings.TrimRight(os.Getenv("DORY_API_URL"), "/")
	threadID = strings.TrimSpace(os.Getenv("DORY_THREAD_ID"))
	token = strings.TrimSpace(os.Getenv("DORY_THREAD_TOKEN"))
	if apiURL == "" || threadID == "" || token == "" {
		return "", "", "", errors.New("not inside a Dory thread terminal (missing DORY_API_URL, DORY_THREAD_ID or DORY_THREAD_TOKEN)")
	}
	return apiURL, threadID, token, nil
}

func parseLineRange(s string) (int, int, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, 0, nil
	}
	a, b, hasDash := strings.Cut(s, "-")
	start, err := strconv.Atoi(strings.TrimSpace(a))
	if err != nil || start < 1 {
		return 0, 0, fmt.Errorf("invalid line range %q", s)
	}
	if !hasDash || strings.TrimSpace(b) == "" {
		return start, start, nil
	}
	end, err := strconv.Atoi(strings.TrimSpace(b))
	if err != nil || end < start {
		return 0, 0, fmt.Errorf("invalid line range %q", s)
	}
	return start, end, nil
}

func readPipedStdin() (string, error) {
	fi, err := os.Stdin.Stat()
	if err != nil || (fi.Mode()&os.ModeCharDevice) != 0 {
		return "", nil
	}
	b, err := io.ReadAll(io.LimitReader(os.Stdin, 256<<10))
	if err != nil {
		return "", err
	}
	return strings.TrimRight(string(b), "\r\n"), nil
}

func readFileLines(path string, start, end int) (string, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	lines := strings.Split(strings.ReplaceAll(string(b), "\r\n", "\n"), "\n")
	if start < 1 {
		start = 1
	}
	if end < start || end > len(lines) {
		end = len(lines)
	}
	if start > len(lines) {
		return "", nil
	}
	return strings.Join(lines[start-1:end], "\n"), nil
}

func postThreadJSON(apiURL, path, token string, payload any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, apiURL+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("dory api %s: %s", resp.Status, strings.TrimSpace(string(msg)))
	}
	return nil
}

func runAttach(args []string) error {
	fs := flag.NewFlagSet("attach", flag.ContinueOnError)
	file := fs.String("file", "", "file path for a code quote")
	lines := fs.String("lines", "", "line range START or START-END")
	reply := fs.String("reply", "", "optional note attached to the quote")
	if err := fs.Parse(args); err != nil {
		return err
	}
	apiURL, threadID, token, err := threadEnv()
	if err != nil {
		return err
	}
	start, end, err := parseLineRange(*lines)
	if err != nil {
		return err
	}
	piped, err := readPipedStdin()
	if err != nil {
		return err
	}
	text := strings.TrimSpace(strings.Join(fs.Args(), " "))
	snippet := ""
	if *file != "" {
		snippet = piped
		if snippet == "" && start > 0 {
			snippet, _ = readFileLines(*file, start, end)
		}
	} else if piped != "" {
		if text != "" {
			text = text + "\n" + piped
		} else {
			text = piped
		}
	}
	if text == "" && snippet == "" && *file == "" {
		return errors.New("usage: dory attach [--file PATH] [--lines START[-END]] [--reply NOTE] [TEXT...]")
	}
	return postThreadJSON(apiURL, "/api/threads/"+threadID+"/composer", token, map[string]any{
		"text":    text,
		"file":    *file,
		"start":   start,
		"end":     end,
		"snippet": snippet,
		"reply":   *reply,
	})
}

func runSend(args []string) error {
	fs := flag.NewFlagSet("send", flag.ContinueOnError)
	file := fs.String("file", "", "optional file path to include")
	lines := fs.String("lines", "", "line range START or START-END")
	if err := fs.Parse(args); err != nil {
		return err
	}
	apiURL, threadID, token, err := threadEnv()
	if err != nil {
		return err
	}
	start, end, err := parseLineRange(*lines)
	if err != nil {
		return err
	}
	piped, err := readPipedStdin()
	if err != nil {
		return err
	}
	var parts []string
	if *file != "" {
		ref := *file
		if start > 0 {
			if end > start {
				ref = fmt.Sprintf("%s:%d-%d", ref, start, end)
			} else {
				ref = fmt.Sprintf("%s:%d", ref, start)
			}
		}
		snippet := piped
		if snippet == "" && start > 0 {
			snippet, _ = readFileLines(*file, start, end)
		}
		if snippet != "" {
			parts = append(parts, fmt.Sprintf("`%s`\n```\n%s\n```", ref, snippet))
		} else {
			parts = append(parts, fmt.Sprintf("`%s`", ref))
		}
	} else if piped != "" {
		parts = append(parts, piped)
	}
	if msg := strings.TrimSpace(strings.Join(fs.Args(), " ")); msg != "" {
		parts = append(parts, msg)
	}
	if len(parts) == 0 {
		return errors.New("usage: dory send [--file PATH] [--lines START[-END]] [MESSAGE...]")
	}
	return postThreadJSON(apiURL, "/api/threads/"+threadID+"/messages", token, map[string]any{
		"text": strings.Join(parts, "\n\n"),
	})
}
