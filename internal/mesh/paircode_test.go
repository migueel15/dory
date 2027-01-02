package mesh

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"net/http"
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
		"   ":         "",
		"":            "",
	}
	for in, want := range cases {
		if got := normalizePairCode(in); got != want {
			t.Errorf("normalizePairCode(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestIsPairCode(t *testing.T) {
	for _, code := range []string{"1234-5678", "0000-0000"} {
		if !isPairCode(code) {
			t.Errorf("isPairCode(%q) = false, want true", code)
		}
	}
	for _, code := range []string{"", "   ", "12345678", "1234-567", "12ab-5678", "1234_5678"} {
		if isPairCode(code) {
			t.Errorf("isPairCode(%q) = true, want false", code)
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

func TestPairRejectsInvalidCodes(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a, b := start(t, ctx, "portatil"), start(t, ctx, "servidor")
	address := fmt.Sprintf("127.0.0.1:%d", a.m.port)
	for _, code := range []string{"", "   ", "1234-567", "12ab-5678"} {
		if _, err := b.m.Pair(ctx, address, code); err == nil {
			t.Errorf("Pair accepted invalid code %q", code)
		}
	}
}

// An old node client proves the code exactly as typed, without inserting the
// hyphen, and must still pair and verify the answer from the new server.
func TestOldClientPairHandshake(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a, b := start(t, ctx, "servidor"), start(t, ctx, "portatil")
	code, _ := a.m.PairCode()
	raw := strings.ReplaceAll(code, "-", "")
	body, err := json.Marshal(pairRequest{
		NodeID:  b.m.log.Node(),
		Name:    b.m.name,
		Address: fmt.Sprintf(":%d", b.m.port),
		Proof:   proof(raw, b.m.id.PublicKey(), a.m.id.PublicKey()),
	})
	if err != nil {
		t.Fatal(err)
	}
	client := b.m.probeClient(a.m.id.PublicKey(), nil)
	defer client.CloseIdleConnections()
	url := fmt.Sprintf("https://127.0.0.1:%d%s/pair", a.m.port, peerPrefix)
	post := func() (int, pairResponse) {
		t.Helper()
		resp, err := client.Post(url, "application/json", bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out pairResponse
		if resp.StatusCode == http.StatusOK {
			if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
				t.Fatal(err)
			}
		}
		return resp.StatusCode, out
	}
	status, out := post()
	if status != http.StatusOK {
		t.Fatalf("old client pairing status = %d, want 200", status)
	}
	if want := proof(raw, a.m.id.PublicKey(), b.m.id.PublicKey()); out.Proof != want {
		t.Fatalf("old client proof = %q, want %q", out.Proof, want)
	}
	if status, _ := post(); status != http.StatusForbidden {
		t.Fatalf("reusing a consumed code = %d, want 403", status)
	}
	a.m.mu.Lock()
	leftCode, leftExp := a.m.pairCode, a.m.pairExp
	a.m.mu.Unlock()
	if leftCode != "" || !leftExp.IsZero() {
		t.Fatalf("consumed code left active: code=%q exp=%v", leftCode, leftExp)
	}
}

func TestDevicePairRejectsInvalidOldAndConsumedCodes(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a := start(t, ctx, "servidor")
	a.m.IssueDevice = func(context.Context, string) (string, error) { return "secret", nil }
	phone := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
	url := fmt.Sprintf("https://127.0.0.1:%d/device/v1/pair", a.m.port)
	post := func(code string) (int, map[string]string) {
		t.Helper()
		payload, err := json.Marshal(map[string]string{"code": code, "name": "pixel"})
		if err != nil {
			t.Fatal(err)
		}
		resp, err := phone.Post(url, "application/json", bytes.NewReader(payload))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out map[string]string
		if resp.StatusCode == http.StatusOK {
			if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
				t.Fatal(err)
			}
		}
		return resp.StatusCode, out
	}
	for _, code := range []string{"", "   ", "1234-567", "12ab-5678"} {
		if status, _ := post(code); status != http.StatusBadRequest {
			t.Errorf("invalid code %q = %d, want 400", code, status)
		}
	}

	// An old phone client proves the eight digits without the hyphen.
	code, _ := a.m.PairCode()
	raw := strings.ReplaceAll(code, "-", "")
	status, out := post(raw)
	if status != http.StatusOK || out["token"] != "secret" || out["proof"] != proof(raw, a.m.id.DevicePin, "device") {
		t.Fatalf("old phone pairing: %d %v", status, out)
	}
	if status, _ := post(raw); status != http.StatusForbidden {
		t.Fatalf("reusing a consumed code = %d, want 403", status)
	}
	a.m.mu.Lock()
	leftCode, leftExp := a.m.pairCode, a.m.pairExp
	a.m.mu.Unlock()
	if leftCode != "" || !leftExp.IsZero() {
		t.Fatalf("consumed code left active: code=%q exp=%v", leftCode, leftExp)
	}

	// Surrounding and inner spaces are accepted but still consumed once.
	code, _ = a.m.PairCode()
	spaced := " " + code[:4] + " " + code[4:] + " "
	status, out = post(spaced)
	if status != http.StatusOK || out["token"] != "secret" || out["proof"] != proof(spaced, a.m.id.DevicePin, "device") {
		t.Fatalf("spaced phone pairing: %d %v", status, out)
	}
	if status, _ := post(spaced); status != http.StatusForbidden {
		t.Fatalf("reusing a spaced consumed code = %d, want 403", status)
	}
}
