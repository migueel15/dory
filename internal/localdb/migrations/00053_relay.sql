-- +goose Up
-- Replicated: the personal relay of the mesh (ADR-069). No column holds a
-- secret in clear; webhook secrets are sealed for each node.
CREATE TABLE relays (
  id text PRIMARY KEY,
  url text NOT NULL DEFAULT '',
  script_name text NOT NULL DEFAULT '',
  account_id text NOT NULL DEFAULT '',
  account_name text NOT NULL DEFAULT '',
  owner_node text NOT NULL DEFAULT '',
  worker_version text NOT NULL DEFAULT '',
  limits text NOT NULL DEFAULT '{}' CHECK (json_type(limits) = 'object'),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  archived_at text
);

CREATE TABLE relay_nodes (
  node_id text PRIMARY KEY,
  public_key text NOT NULL DEFAULT '',
  token_hash text NOT NULL DEFAULT '',
  revoked_at text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  archived_at text
);

CREATE TABLE relay_webhooks (
  id text PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  kind text NOT NULL DEFAULT 'generic',
  auth text NOT NULL DEFAULT 'bearer',
  repo text NOT NULL DEFAULT '',
  sealed_secrets text NOT NULL DEFAULT '{}' CHECK (json_type(sealed_secrets) = 'object'),
  external_id text NOT NULL DEFAULT '',
  enabled integer NOT NULL DEFAULT 1,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  archived_at text
);

-- Local, never replicated. Bodies are encrypted with the relay key of this
-- node; a rejected delivery keeps no content.
CREATE TABLE relay_events (
  id text PRIMARY KEY,
  webhook_id text NOT NULL,
  kind text NOT NULL DEFAULT '',
  repo text NOT NULL DEFAULT '',
  content_type text NOT NULL DEFAULT '',
  headers text NOT NULL DEFAULT '{}',
  nonce blob,
  body blob,
  test integer NOT NULL DEFAULT 0,
  rejected text NOT NULL DEFAULT '',
  received_at text NOT NULL,
  processed_at text
);
CREATE INDEX relay_events_pending_idx ON relay_events(processed_at, received_at);
CREATE INDEX relay_events_webhook_idx ON relay_events(webhook_id, received_at);

CREATE TABLE relay_credentials (
  name text PRIMARY KEY,
  nonce blob NOT NULL,
  ciphertext blob NOT NULL,
  updated_at text NOT NULL
);

CREATE TABLE relay_state (
  key text PRIMARY KEY,
  value text NOT NULL
);

-- +goose Down
DROP TABLE relay_state;
DROP TABLE relay_credentials;
DROP TABLE relay_events;
DROP TABLE relay_webhooks;
DROP TABLE relay_nodes;
DROP TABLE relays;
