package mcp

import (
	"bytes"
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
			return attachMCPAppRef(ctx, s, res, connectorID, name, args, uiURI, ann), nil
		})
	}
}

// attachMCPAppRef persists the exact tool input and result as a thread
// attachment (so every harness gets identical data regardless of wrapping or
// truncation) and embeds a compact mcp_app reference in the tool result.
func attachMCPAppRef(ctx context.Context, s *Deps, res *sdk.CallToolResult, connectorID, namespacedTool string, args json.RawMessage, uiURI string, ann *connectors.ToolAnnotations) *sdk.CallToolResult {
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
	appMeta := map[string]any{
		"connector_id": connectorID,
		"tool":         namespacedTool,
		"resource_uri": uiURI,
		"title":        title,
	}
	if s != nil && s.Runtime != nil {
		if threadID, _ := ctx.Value(threadKey{}).(string); threadID != "" {
			var inputVal any
			if len(args) > 0 {
				_ = json.Unmarshal(args, &inputVal)
			}
			snapshot, err := json.Marshal(map[string]any{
				"input":  inputVal,
				"result": res,
			})
			if err == nil {
				if a, err := s.Runtime.SaveAttachment(threadID, "mcp-app.json", "application/json", bytes.NewReader(snapshot)); err == nil && a.ID != "" {
					appMeta["attachment_id"] = a.ID
				}
			}
		}
	}
	clone := *res
	clone.Content = make([]sdk.Content, len(res.Content))
	copy(clone.Content, res.Content)

	// Keep StructuredContent in sync so harnesses like Claude Code that prefer
	// structuredContent over content[0] also preserve the mcp_app reference.
	if clone.StructuredContent != nil {
		if rawSC, err := json.Marshal(clone.StructuredContent); err == nil {
			var obj map[string]any
			if err := json.Unmarshal(rawSC, &obj); err == nil && obj != nil {
				obj["mcp_app"] = appMeta
				clone.StructuredContent = obj
			}
		}
	}

	// Embed mcp_app into the first TextContent block so harnesses that only
	// surface content[0] still preserve the reference in the chat message.
	if len(clone.Content) > 0 {
		if tc, ok := clone.Content[0].(*sdk.TextContent); ok && tc != nil {
			var obj map[string]any
			if err := json.Unmarshal([]byte(tc.Text), &obj); err == nil && obj != nil {
				obj["mcp_app"] = appMeta
				if merged, err := json.Marshal(obj); err == nil {
					clone.Content[0] = &sdk.TextContent{Text: string(merged)}
					return &clone
				}
			}
			if raw, err := json.Marshal(map[string]any{"mcp_app": appMeta}); err == nil {
				clone.Content[0] = &sdk.TextContent{Text: tc.Text + "\n" + string(raw)}
				return &clone
			}
		}
	}
	raw, err := json.Marshal(map[string]any{"mcp_app": appMeta})
	if err != nil {
		return res
	}
	clone.Content = append(clone.Content, &sdk.TextContent{Text: string(raw)})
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
