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

// The app built with the key of a development node enters without a code; the
// key alone, another key or a proof made for another certificate do not.
func TestAppPairing(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a := start(t, ctx, "a")
	a.m.IssueDevice = func(context.Context, string) (string, error) { return "secret", nil }
	phone := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
	post := func(sent string) (int, map[string]string) {
		t.Helper()
		resp, err := phone.Post(fmt.Sprintf("https://127.0.0.1:%d/device/v1/pair-app", a.m.port), "application/json", strings.NewReader(`{"name":"pixel","proof":"`+sent+`"}`))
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
	pin := a.m.id.DevicePin
	if status, _ := post(proof("", "app", pin)); status != http.StatusNotFound {
		t.Fatalf("a node without key answered %d", status)
	}
	a.m.AppKey = "key"
	for name, sent := range map[string]string{"empty": "", "key": "key", "other key": proof("other", "app", pin), "other certificate": proof("key", "app", "x"), "answer of the node": proof("key", pin, "device")} {
		if status, _ := post(sent); status != http.StatusForbidden {
			t.Fatalf("%s: got %d, want 403", name, status)
		}
	}
	status, out := post(proof("key", "app", pin))
	if status != http.StatusOK || out["token"] != "secret" || out["proof"] != proof("key", pin, "device") {
		t.Fatalf("pair: %d %v", status, out)
	}
}
