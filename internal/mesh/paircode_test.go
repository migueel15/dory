package mesh

import (
	"context"
	"fmt"
	"strings"
	"testing"
)

func TestNormalizePairCode(t *testing.T) {
	cases := map[string]string{
		"1234-5678":   "1234-5678",
		"12345678":    "1234-5678",
		"1234 5678":   "1234-5678",
		" 12-34-5678": "1234-5678",
		"1234-567":    "1234-567",
		"12ab-5678":   "12ab-5678",
		"":            "",
	}
	for in, want := range cases {
		if got := normalizePairCode(in); got != want {
			t.Errorf("normalizePairCode(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestPairAcceptsCodeWithoutHyphen(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a, b := start(t, ctx, "portatil"), start(t, ctx, "servidor")
	code, _ := a.m.PairCode()
	if _, err := b.m.Pair(ctx, fmt.Sprintf("127.0.0.1:%d", a.m.port), strings.ReplaceAll(code, "-", "")); err != nil {
		t.Fatal(err)
	}
}
