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
		connectorID, name, uiURI, ann := tool.Connector, tool.Name, tool.UIResourceURI, tool.Annotations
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
			return attachMCPAppRef(res, connectorID, name, uiURI, ann), nil
		})
	}
}

// attachMCPAppRef appends a compact JSON reference when a connector tool
// declares a ui:// MCP App resource, allowing the chat UI to render it inline.
func attachMCPAppRef(res *sdk.CallToolResult, connectorID, namespacedTool, uiURI string, ann *connectors.ToolAnnotations) *sdk.CallToolResult {
	if res == nil || res.IsError {
		return res
	}
	if uiURI == "" && len(res.Meta) > 0 {
		if rawUI, ok := res.Meta["ui"].(map[string]any); ok {
			if u, ok := rawUI["resourceUri"].(string); ok {
				uiURI = u
			}
		} else if u, ok := res.Meta["ui/resourceUri"].(string); ok {
			uiURI = u
		}
	}
	if uiURI == "" {
		return res
	}
	title := namespacedTool
	if ann != nil && ann.Title != "" {
		title = ann.Title
	}
	ref := map[string]any{
		"mcp_app": map[string]any{
			"connector_id": connectorID,
			"tool":         namespacedTool,
			"resource_uri": uiURI,
			"title":        title,
		},
	}
	raw, err := json.Marshal(ref)
	if err != nil {
		return res
	}
	clone := *res
	clone.Content = make([]sdk.Content, len(res.Content)+1)
	copy(clone.Content, res.Content)
	clone.Content[len(res.Content)] = &sdk.TextContent{Text: string(raw)}
	return &clone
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
