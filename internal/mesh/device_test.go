package mesh

import (
	"context"
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

// A phone has no client certificate: it pairs with the code, gets a token and
// a proof bound to the node key, and wrong codes close pairing.
func TestDevicePairing(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a := start(t, ctx, "a")
	a.m.IssueDevice = func(context.Context, string) (string, error) { return "secret", nil }
	phone := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
	url := fmt.Sprintf("https://127.0.0.1:%d/device/v1/pair", a.m.port)
	post := func(code string) (int, map[string]string) {
		t.Helper()
		resp, err := phone.Post(url, "application/json", strings.NewReader(`{"code":"`+code+`","name":"pixel"}`))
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

	code, _ := a.m.PairCode()
	status, out := post(code)
	if status != http.StatusOK || out["token"] != "secret" || out["proof"] != proof(code, a.m.id.DevicePin, "device") {
		t.Fatalf("pair: %d %v", status, out)
	}
	if status, _ = post(code); status != http.StatusForbidden {
		t.Fatalf("a used code must fail, got %d", status)
	}

	// Clients that send the eight digits without the hyphen still pair, and
	// the proof uses the code as sent so those clients can verify it.
	code, _ = a.m.PairCode()
	raw := strings.ReplaceAll(code, "-", "")
	status, out = post(raw)
	if status != http.StatusOK || out["token"] != "secret" || out["proof"] != proof(raw, a.m.id.DevicePin, "device") {
		t.Fatalf("pair without hyphen: %d %v", status, out)
	}

	code, _ = a.m.PairCode()
	for range devicePairMaxFails {
		if status, _ := post(wrongCode(code)); status != http.StatusForbidden {
			t.Fatalf("wrong code: %d", status)
		}
	}
	if status, _ = post(code); status != http.StatusForbidden {
		t.Fatalf("pairing must close after wrong codes, got %d", status)
	}
}

// Phones and browsers negotiate HTTP/2 over the mesh TLS port while still
// receiving the ECDSA certificate pinned at pairing time.
func TestDeviceHTTP2(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a := start(t, ctx, "a")
	a.m.Web = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("ok"))
	})
	client := &http.Client{
		Transport: &http.Transport{
			ForceAttemptHTTP2: true,
			TLSClientConfig: &tls.Config{
				InsecureSkipVerify: true,
				NextProtos:         []string{"h2", "http/1.1"},
			},
		},
	}
	resp, err := client.Get(fmt.Sprintf("https://127.0.0.1:%d/", a.m.port))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.ProtoMajor != 2 {
		t.Fatalf("expected HTTP/2, got %s", resp.Proto)
	}
	if resp.TLS == nil || len(resp.TLS.PeerCertificates) == 0 {
		t.Fatal("missing peer certificate")
	}
	cert := resp.TLS.PeerCertificates[0]
	if _, ok := cert.PublicKey.(*ecdsa.PublicKey); !ok {
		t.Fatalf("expected ECDSA certificate, got %T", cert.PublicKey)
	}
	spki, err := x509.MarshalPKIXPublicKey(cert.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(spki)
	gotPin := base64.RawURLEncoding.EncodeToString(sum[:])
	if gotPin != a.m.id.DevicePin {
		t.Fatalf("pin mismatch: got %q, want %q", gotPin, a.m.id.DevicePin)
	}
}

// Isolated nodes bind their TLS port to 127.0.0.1 only, never the network.
func TestIsolatedListenAddr(t *testing.T) {
	m := &Mesh{port: 7710, DevicesOnly: true}
	if got := m.listenAddr(); got != "127.0.0.1:7710" {
		t.Fatalf("isolated listenAddr = %q, want 127.0.0.1:7710", got)
	}
	m.DevicesOnly = false
	if got := m.listenAddr(); got != ":7710" {
		t.Fatalf("normal listenAddr = %q, want :7710", got)
	}
}
