package mcp

import (
	"context"
	"encoding/json"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/connectors"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// connectorBuildTimeout bounds how long building a server may wait for the
// upstream connectors. A slow or unreachable connector is skipped.
const connectorBuildTimeout = 45 * time.Second

// addConnectorTools registers the tools of the gateway for the given scope.
// The input schema is forwarded from the upstream unchanged, and the call is
// delegated to the gateway, which decides whether it is local or a peer.
func addConnectorTools(srv *sdk.Server, s *Deps, scope connectors.Scope) {
	if s.Connectors == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), connectorBuildTimeout)
	defer cancel()
	tools, err := s.Connectors.Tools(ctx, scope)
	if err != nil {
		return
	}
	for _, tool := range tools {
		connectorID, name := tool.Connector, tool.Name
		srv.AddTool(&sdk.Tool{
			Name:        name,
			Description: tool.Description,
			InputSchema: connectorSchema(tool.InputSchema),
		}, func(ctx context.Context, req *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			if !auth.Allowed(ctx, "write") {
				return toolError(apperr.Newf(apperr.Forbidden, "the write scope is required")), nil
			}
			var args json.RawMessage
			if req != nil && req.Params != nil {
				args = req.Params.Arguments
			}
			res, err := s.Connectors.Call(ctx, connectorID, name, args)
			if err != nil {
				return toolError(err), nil
			}
			return res, nil
		})
	}
}

// connectorSchema keeps the upstream schema as it came, but falls back to an
// empty object schema when it is absent or not an object, because the SDK
// rejects anything else.
func connectorSchema(raw json.RawMessage) any {
	fallback := json.RawMessage(`{"type":"object"}`)
	if len(raw) == 0 {
		return fallback
	}
	var schema map[string]any
	if err := json.Unmarshal(raw, &schema); err != nil || schema == nil {
		return fallback
	}
	if typ, _ := schema["type"].(string); typ != "object" {
		return fallback
	}
	return raw
}
