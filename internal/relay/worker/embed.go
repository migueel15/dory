// Package worker embeds the Cloudflare Worker of the personal relay (ADR-069).
package worker

import _ "embed"

// Source is the single ES module to upload.
//
//go:embed worker.js
var Source string

const (
	// Version is deployed as the VERSION binding. Raise it with every change to
	// worker.js: Settings only offers an update when it differs.
	Version = "1"
	// CompatibilityDate is the Workers runtime date the script is written for.
	CompatibilityDate = "2026-11-01"
	// ClassName is the Durable Object class exported by the script.
	ClassName = "Relay"
)
