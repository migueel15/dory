package mesh

import (
	"context"
	"crypto/tls"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/apperr"
)

func TestDevicesOnlyRejectsNodePairing(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a := start(t, ctx, "aislado")
	a.m.DevicesOnly = true
	client := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
	url := fmt.Sprintf("https://127.0.0.1:%d%s/pair", a.m.port, peerPrefix)
	resp, err := client.Post(url, "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("acceptPair status = %d, want 403", resp.StatusCode)
	}
	if _, err := a.m.Pair(ctx, fmt.Sprintf("127.0.0.1:%d", a.m.port), "0000-0000"); apperr.CodeOf(err) != apperr.Forbidden {
		t.Fatalf("Pair = %v, want forbidden", err)
	}
}
