package app

import (
	"strings"

	"github.com/migueel15/dory/internal/data"
)

type heading struct {
	level, line int
	title       string
}

// headings finds the ATX headings of a Markdown text, skipping fenced code.
func headings(lines []string) []heading {
	var out []heading
	fence := ""
	for i, line := range lines {
		text := strings.TrimSpace(line)
		if fence != "" {
			if strings.HasPrefix(text, fence) {
				fence = ""
			}
			continue
		}
		if strings.HasPrefix(text, "```") || strings.HasPrefix(text, "~~~") {
			fence = text[:3]
			continue
		}
		level := len(text) - len(strings.TrimLeft(text, "#"))
		if level >= 1 && level <= 6 && strings.HasPrefix(text[level:], " ") {
			out = append(out, heading{level, i, strings.TrimSpace(text[level:])})
		}
	}
	return out
}

// Outline is the headings of a document, as written.
func Outline(body string) []string {
	out := []string{}
	for _, h := range headings(strings.Split(body, "\n")) {
		out = append(out, strings.Repeat("#", h.level)+" "+h.title)
	}
	return out
}

// Section is the text under one heading, with its subsections. The name is the
// heading with or without its #; it must match exactly one.
func Section(body, name string) (string, error) {
	lines := strings.Split(body, "\n")
	all := headings(lines)
	want := strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(name), "#"))
	found := []int{}
	for i, h := range all {
		if strings.EqualFold(h.title, want) {
			found = append(found, i)
		}
	}
	if len(found) != 1 {
		return "", data.ErrInvalid.Msgf("section %q matches %d headings; read the outline", name, len(found))
	}
	start, end := all[found[0]], len(lines)
	for _, h := range all[found[0]+1:] {
		if h.level <= start.level {
			end = h.line
			break
		}
	}
	return strings.TrimSpace(strings.Join(lines[start.line:end], "\n")), nil
}
