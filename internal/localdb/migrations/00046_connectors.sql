-- +goose Up
-- Replicated: connectors are the definition of the remote MCP servers Dory
-- exposes to every harness. Only public data lives here; tokens and the BYO
-- client secret stay in the local connector_credentials table.
CREATE TABLE connectors (
  id text PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  icon text NOT NULL DEFAULT '',
  url text NOT NULL,
  scope text NOT NULL DEFAULT 'both' CHECK (scope IN ('chat','code','both')),
  enabled integer NOT NULL DEFAULT 1,
  auth_kind text NOT NULL DEFAULT 'none' CHECK (auth_kind IN ('none','oauth','byo_oauth','bearer')),
  preset text NOT NULL DEFAULT '',
  owner_node text NOT NULL DEFAULT '',
  oauth_config_json text NOT NULL DEFAULT '{}' CHECK (json_type(oauth_config_json) = 'object'),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  archived_at text
);
CREATE INDEX connectors_owner_idx ON connectors(owner_node);
CREATE INDEX connectors_scope_idx ON connectors(scope);

-- Local, never replicated: the credentials authorized by this node, with the
-- AES-256-GCM nonce and ciphertext. AAD is the connector id.
CREATE TABLE connector_credentials (
  connector_id text PRIMARY KEY,
  nonce blob NOT NULL,
  ciphertext blob NOT NULL,
  updated_at text NOT NULL
);

-- +goose Down
DROP TABLE connector_credentials;
DROP TABLE connectors;
