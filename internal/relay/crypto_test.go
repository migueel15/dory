package relay

import (
	"crypto/ecdh"
	"crypto/rand"
	"encoding/json"
	"testing"
	"time"
)

// sealEnvelope builds a delivery the way ADR-069 says the Worker does.
func sealEnvelope(t *testing.T, node, publicKey, id, webhook string, headers map[string]string, body []byte) Envelope {
	t.Helper()
	public, err := b64.DecodeString(publicKey)
	if err != nil {
		t.Fatal(err)
	}
	ephemeral, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	wrapping, err := sharedKey(ephemeral, public, id, "dory-relay-wrap-v1|"+node)
	if err != nil {
		t.Fatal(err)
	}
	key := randomBytes(32)
	wrapIV, wrapped, err := seal(wrapping, key, nil)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := json.Marshal(payload{Method: "POST", ContentType: "application/json", Headers: headers, BodyB64: b64.EncodeToString(body)})
	if err != nil {
		t.Fatal(err)
	}
	iv, ciphertext, err := seal(key, plain, []byte("dory-relay-v1|"+id+"|"+webhook))
	if err != nil {
		t.Fatal(err)
	}
	return Envelope{V: 1, ID: id, WebhookID: webhook, ReceivedAt: time.Now().UTC(), ExpiresAt: time.Now().Add(time.Hour).UTC(),
		IV: b64.EncodeToString(iv), Ciphertext: b64.EncodeToString(ciphertext),
		Key: EnvelopeKey{EPK: b64.EncodeToString(ephemeral.PublicKey().Bytes()), IV: b64.EncodeToString(wrapIV), Wrapped: b64.EncodeToString(wrapped)}}
}

func TestEnvelopeAndSecrets(t *testing.T) {
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	public := b64.EncodeToString(key.PublicKey().Bytes())
	e := sealEnvelope(t, "n1", public, "e1", "w1", map[string]string{"X-Dory-Test": "1"}, []byte("hello"))
	p, body, err := openEnvelope(key, "n1", e)
	if err != nil || string(body) != "hello" || p.Headers["x-dory-test"] != "1" {
		t.Fatalf("open = %q %v %v", body, p.Headers, err)
	}
	if _, _, err := openEnvelope(key, "n2", e); err == nil {
		t.Fatal("opened the key of another node")
	}
	e.WebhookID = "w2"
	if _, _, err := openEnvelope(key, "n1", e); err == nil {
		t.Fatal("opened with another associated data")
	}

	copySealed, err := sealSecrets("w1", "n1", public, []secret{{Value: "s"}})
	if err != nil {
		t.Fatal(err)
	}
	got, err := openSecrets(key, "w1", "n1", copySealed)
	if err != nil || len(got) != 1 || got[0].Value != "s" {
		t.Fatalf("secrets = %v %v", got, err)
	}
	if _, err := openSecrets(key, "w2", "n1", copySealed); err == nil {
		t.Fatal("secrets moved to another webhook")
	}
}

func TestVerify(t *testing.T) {
	body := []byte(`{"a":1}`)
	at := time.Now()
	past := at.Add(-time.Minute)
	for _, auth := range []string{AuthGitHub, AuthBearer, AuthHMAC} {
		header, sent := testRequest(auth, "secret", at)
		headers := map[string]string{
			"x-hub-signature-256": header.Get("X-Hub-Signature-256"),
			"x-dory-timestamp":    header.Get("X-Dory-Timestamp"),
			"x-dory-signature":    header.Get("X-Dory-Signature"),
		}
		if auth == AuthBearer {
			headers["x-dory-bearer-sha256"] = hashHex("secret")
		}
		if !verify(auth, []secret{{Value: "secret"}}, headers, sent, at) {
			t.Errorf("%s: valid delivery rejected", auth)
		}
		if verify(auth, []secret{{Value: "other"}}, headers, sent, at) {
			t.Errorf("%s: wrong secret accepted", auth)
		}
		if verify(auth, []secret{{Value: "secret", ExpiresAt: &past}}, headers, sent, at) {
			t.Errorf("%s: expired secret accepted", auth)
		}
		if auth != AuthBearer && verify(auth, []secret{{Value: "secret"}}, headers, body, at) {
			t.Errorf("%s: changed body accepted", auth)
		}
	}
}
