package data

import "encoding/json"

// RelayID is the id of the only relay of a mesh.
const RelayID = "relay"

// Relay is the Worker of the mesh in the user's Cloudflare account.
type Relay struct {
	ID            string          `json:"id"`
	URL           string          `json:"url"`
	ScriptName    string          `json:"script_name"`
	AccountID     string          `json:"account_id"`
	AccountName   string          `json:"account_name"`
	OwnerNode     string          `json:"owner_node"`
	WorkerVersion string          `json:"worker_version"`
	Limits        json.RawMessage `json:"limits"`
	CreatedAt     string          `json:"created_at"`
	UpdatedAt     string          `json:"updated_at"`
	ArchivedAt    *string         `json:"archived_at"`
}

// RelayNode is what a node publishes to read the relay.
type RelayNode struct {
	NodeID     string  `json:"node_id"`
	PublicKey  string  `json:"public_key"`
	TokenHash  string  `json:"token_hash"`
	RevokedAt  *string `json:"revoked_at"`
	CreatedAt  string  `json:"created_at"`
	UpdatedAt  string  `json:"updated_at"`
	ArchivedAt *string `json:"archived_at"`
}

// RelayWebhook is one public entry of the relay. SealedSecrets maps a node id
// to the secrets encrypted for its public key.
type RelayWebhook struct {
	ID            string          `json:"id"`
	Name          string          `json:"name"`
	Kind          string          `json:"kind"`
	Auth          string          `json:"auth"`
	Repo          string          `json:"repo"`
	SealedSecrets json.RawMessage `json:"sealed_secrets"`
	ExternalID    string          `json:"external_id"`
	Enabled       int64           `json:"enabled"`
	CreatedAt     string          `json:"created_at"`
	UpdatedAt     string          `json:"updated_at"`
	ArchivedAt    *string         `json:"archived_at"`
}

func (s *Store) Relays() Resource[Relay]         { return Resource[Relay]{s, "relay"} }
func (s *Store) RelayNodes() Resource[RelayNode] { return Resource[RelayNode]{s, "relay_node"} }
func (s *Store) RelayWebhooks() Resource[RelayWebhook] {
	return Resource[RelayWebhook]{s, "relay_webhook"}
}
