package relay

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// Envelope is a delivery as the Worker stores it (ADR-069).
type Envelope struct {
	V          int         `json:"v"`
	ID         string      `json:"id"`
	WebhookID  string      `json:"webhook_id"`
	ReceivedAt time.Time   `json:"received_at"`
	ExpiresAt  time.Time   `json:"expires_at"`
	Ciphertext string      `json:"ciphertext"`
	IV         string      `json:"iv"`
	Key        EnvelopeKey `json:"key"`
}

// EnvelopeKey is the event key wrapped for one node.
type EnvelopeKey struct {
	EPK     string `json:"epk"`
	IV      string `json:"iv"`
	Wrapped string `json:"wrapped"`
}

// payload is the decrypted content of an envelope.
type payload struct {
	Method      string            `json:"method"`
	ContentType string            `json:"content_type"`
	Headers     map[string]string `json:"headers"`
	BodyB64     string            `json:"body_b64"`
}

// secret is one accepted signing secret; ExpiresAt is set on the previous one
// after a rotation.
type secret struct {
	Value     string     `json:"value"`
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
}

// sealed is the copy of the secrets of a webhook for one node.
type sealed struct {
	// PublicKey tells the owner to seal again when the node changes its key.
	PublicKey string `json:"public_key"`
	EPK       string `json:"epk"`
	IV        string `json:"iv"`
	Data      string `json:"data"`
}

const (
	eventAAD   = "dory-relay-v1|"
	wrapInfo   = "dory-relay-wrap-v1|"
	secretInfo = "dory-relay-secret-v1|"
)

var errDecrypt = errors.New("relay: cannot decrypt")

var b64 = base64.StdEncoding

func newAEAD(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func seal(key, plain, aad []byte) (nonce, out []byte, err error) {
	aead, err := newAEAD(key)
	if err != nil {
		return nil, nil, err
	}
	nonce = randomBytes(aead.NonceSize())
	return nonce, aead.Seal(nil, nonce, plain, aad), nil
}

func open(key, nonce, data, aad []byte) ([]byte, error) {
	aead, err := newAEAD(key)
	if err != nil {
		return nil, err
	}
	if len(nonce) != aead.NonceSize() {
		return nil, errDecrypt
	}
	plain, err := aead.Open(nil, nonce, data, aad)
	if err != nil {
		return nil, errDecrypt
	}
	return plain, nil
}

// sharedKey derives an AES-256 key from an ECDH exchange with HKDF-SHA256.
func sharedKey(private *ecdh.PrivateKey, public []byte, salt, info string) ([]byte, error) {
	peer, err := ecdh.P256().NewPublicKey(public)
	if err != nil {
		return nil, errDecrypt
	}
	shared, err := private.ECDH(peer)
	if err != nil {
		return nil, errDecrypt
	}
	return hkdf.Key(sha256.New, shared, []byte(salt), info, 32)
}

func decodeAll(values ...string) ([][]byte, error) {
	out := make([][]byte, len(values))
	for i, v := range values {
		b, err := b64.DecodeString(v)
		if err != nil {
			return nil, errDecrypt
		}
		out[i] = b
	}
	return out, nil
}

// openEnvelope unwraps the event key of this node and decrypts the delivery.
func openEnvelope(private *ecdh.PrivateKey, node string, e Envelope) (payload, []byte, error) {
	var p payload
	if e.V != Protocol {
		return p, nil, errDecrypt
	}
	b, err := decodeAll(e.Key.EPK, e.Key.IV, e.Key.Wrapped, e.IV, e.Ciphertext)
	if err != nil {
		return p, nil, err
	}
	wrapKey, err := sharedKey(private, b[0], e.ID, wrapInfo+node)
	if err != nil {
		return p, nil, err
	}
	key, err := open(wrapKey, b[1], b[2], nil)
	if err != nil || len(key) != 32 {
		return p, nil, errDecrypt
	}
	plain, err := open(key, b[3], b[4], []byte(eventAAD+e.ID+"|"+e.WebhookID))
	if err != nil {
		return p, nil, err
	}
	if err := json.Unmarshal(plain, &p); err != nil {
		return p, nil, errDecrypt
	}
	body, err := b64.DecodeString(p.BodyB64)
	if err != nil {
		return p, nil, errDecrypt
	}
	headers := make(map[string]string, len(p.Headers))
	for name, value := range p.Headers {
		headers[strings.ToLower(name)] = value
	}
	p.Headers = headers
	return p, body, nil
}

// sealSecrets encrypts the secrets of a webhook for the public key of a node.
func sealSecrets(webhook, node, publicKey string, secrets []secret) (sealed, error) {
	public, err := b64.DecodeString(publicKey)
	if err != nil {
		return sealed{}, err
	}
	ephemeral, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return sealed{}, err
	}
	key, err := sharedKey(ephemeral, public, webhook, secretInfo+node)
	if err != nil {
		return sealed{}, err
	}
	plain, err := json.Marshal(secrets)
	if err != nil {
		return sealed{}, err
	}
	nonce, data, err := seal(key, plain, []byte(webhook))
	if err != nil {
		return sealed{}, err
	}
	return sealed{PublicKey: publicKey, EPK: b64.EncodeToString(ephemeral.PublicKey().Bytes()),
		IV: b64.EncodeToString(nonce), Data: b64.EncodeToString(data)}, nil
}

func openSecrets(private *ecdh.PrivateKey, webhook, node string, s sealed) ([]secret, error) {
	b, err := decodeAll(s.EPK, s.IV, s.Data)
	if err != nil {
		return nil, err
	}
	key, err := sharedKey(private, b[0], webhook, secretInfo+node)
	if err != nil {
		return nil, err
	}
	plain, err := open(key, b[1], b[2], []byte(webhook))
	if err != nil {
		return nil, err
	}
	var secrets []secret
	if err := json.Unmarshal(plain, &secrets); err != nil {
		return nil, errDecrypt
	}
	return secrets, nil
}

func sign(value string, parts ...[]byte) string {
	mac := hmac.New(sha256.New, []byte(value))
	for _, part := range parts {
		mac.Write(part)
	}
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

func equal(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

// verify checks a delivery again with the secrets received through the mesh.
// A previous secret counts only for deliveries received before it expired.
// The timestamp window was already enforced by the Worker on arrival.
func verify(auth string, secrets []secret, headers map[string]string, body []byte, received time.Time) bool {
	ok := false
	for _, s := range secrets {
		if s.Value == "" || s.ExpiresAt != nil && !received.Before(*s.ExpiresAt) {
			continue
		}
		switch auth {
		case AuthGitHub:
			ok = equal(headers["x-hub-signature-256"], sign(s.Value, body)) || ok
		case AuthBearer:
			// The Worker replaces the token with its digest before storing.
			ok = equal(headers["x-dory-bearer-sha256"], hashHex(s.Value)) || ok
		case AuthHMAC:
			ts := headers["x-dory-timestamp"]
			ok = ts != "" && equal(headers["x-dory-signature"], sign(s.Value, []byte(ts+"."), body)) || ok
		}
	}
	return ok
}

func randomBytes(n int) []byte {
	b := make([]byte, n)
	rand.Read(b)
	return b
}

func randomHex(n int) string { return hex.EncodeToString(randomBytes(n)) }

// newToken is a random credential safe to use in an HTTP header.
func newToken(prefix string) string {
	return prefix + base64.RawURLEncoding.EncodeToString(randomBytes(32))
}

func hashHex(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}
