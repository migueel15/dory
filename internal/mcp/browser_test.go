package mcp

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/browser"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestBrowserToolsExposeTargetAndSize(t *testing.T) {
	s := &Deps{Browser: &browser.Manager{}}
	tools := toolsOf(t, build(s, false, true))
	for _, name := range []string{
		"browser_open", "browser_navigate", "browser_screenshot", "browser_read",
		"browser_console", "browser_click", "browser_type", "browser_key",
		"browser_scroll", "browser_resize", "browser_show", "browser_close",
		"browser_hover", "browser_move", "browser_drag", "browser_select", "browser_wait",
		"browser_upload", "browser_eval", "browser_record_start", "browser_record_stop",
	} {
		tool := tools[name]
		if tool == nil {
			t.Fatalf("missing %s", name)
		}
		raw, _ := json.Marshal(tool.InputSchema)
		if !strings.Contains(string(raw), `"target"`) {
			t.Errorf("%s schema lacks target: %s", name, raw)
		}
		if !strings.Contains(tool.Description, "target") {
			t.Errorf("%s description does not mention target: %s", name, tool.Description)
		}
	}
	for _, name := range []string{"browser_open", "browser_screenshot"} {
		raw, _ := json.Marshal(tools[name].InputSchema)
		for _, field := range []string{`"width"`, `"height"`} {
			if !strings.Contains(string(raw), field) {
				t.Errorf("%s schema lacks %s: %s", name, field, raw)
			}
		}
		if !strings.Contains(tools[name].Description, "1920x1080") {
			t.Errorf("%s description does not document the default size: %s", name, tools[name].Description)
		}
	}
	raw, _ := json.Marshal(tools["browser_resize"].InputSchema)
	for _, field := range []string{`"width"`, `"height"`, `"theme"`} {
		if !strings.Contains(string(raw), field) {
			t.Errorf("browser_resize schema lacks %s: %s", field, raw)
		}
	}
	desc := tools["browser_resize"].Description
	for _, want := range []string{"prefers-color-scheme", "system", "theme"} {
		if !strings.Contains(desc, want) {
			t.Errorf("browser_resize description lacks %s: %s", want, desc)
		}
	}
}

func TestBrowserResizeRejectsInvalidInput(t *testing.T) {
	cat := buildCatalog(&Deps{Browser: &browser.Manager{}}, false, true)
	def := cat.byName["browser_resize"]
	if def == nil {
		t.Fatal("browser_resize is not registered")
	}
	ctx := auth.AsPeer(context.WithValue(t.Context(), threadKey{}, "thread-1"), "node-1")
	for _, args := range []string{`{}`, `{"theme":"blue"}`} {
		res, err := def.call(ctx, json.RawMessage(args))
		if err != nil {
			t.Fatalf("call failed: %v", err)
		}
		if !res.IsError {
			t.Fatalf("browser_resize %s must fail", args)
		}
	}
}

func TestBrowserShowRejectsInternalTab(t *testing.T) {
	old := internalTab
	internalTab = func(*Deps, string, string) bool { return true }
	defer func() { internalTab = old }()

	cat := buildCatalog(&Deps{Browser: &browser.Manager{}}, false, true)
	def := cat.byName["browser_show"]
	if def == nil {
		t.Fatal("browser_show is not registered")
	}
	ctx := auth.AsPeer(context.WithValue(t.Context(), threadKey{}, "thread-1"), "node-1")
	res, err := def.call(ctx, json.RawMessage(`{"tab_id":"tab-1"}`))
	if err != nil {
		t.Fatalf("call failed: %v", err)
	}
	if !res.IsError {
		t.Fatal("showing an internal tab must be refused")
	}
	text := res.Content[0].(*sdk.TextContent).Text
	if !strings.Contains(text, "isolated headless Chromium") {
		t.Fatalf("unexpected refusal: %s", text)
	}
}
