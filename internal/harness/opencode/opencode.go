package opencode

import (
	"context"
	"path/filepath"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/kit"
	"github.com/migueel15/dory/internal/harness/procpool"
	"github.com/migueel15/dory/internal/update"
)

// OpenCode runs each turn on its own "opencode serve" (opencode_server.go);
// a later turn continues the same session.
type OpenCode struct {
	Bin  string
	pool *procpool.Pool
}

func (OpenCode) ID() string { return "opencode" }

func (o OpenCode) bin() string {
	if o.Bin != "" {
		return o.Bin
	}
	return kit.ResolveBin("opencode")
}

func (o OpenCode) Detect(ctx context.Context) harness.Status {
	bin := o.bin()
	version, ok := kit.Detect(ctx, bin)
	st := harness.Status{ID: "opencode", Name: "OpenCode", Bin: bin, Installed: ok, Version: version}
	if !ok {
		return st
	}
	// Models depend on the providers configured in OpenCode: ask it. The API
	// also lists each model's reasoning variants, so it is kept as the
	// catalog; "models" is the fallback while the service does not answer.
	st.Models = append(st.Models, harness.Model{Slug: "", Name: "Por defecto"})
	if models := o.models(ctx); len(models) > 0 {
		st.Models, st.Catalog = append(st.Models, models...), true
		return st
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	out, _ := cmdexec.CommandContext(ctx, o.bin(), "models").Output()
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			st.Models = append(st.Models, harness.Model{Slug: line, Name: line})
		}
	}
	return st
}

func (o OpenCode) Info() harness.Info {
	return harness.Info{ID: o.ID(), Driver: o.ID(), Name: "OpenCode", Order: 2,
		Capabilities: harness.Capabilities{InteractiveLogin: true, Resume: true, MidTurnRequests: true, UsageReport: true, SystemPrompt: true, DeferredTools: true, ToolPolicy: true}}
}

func (o OpenCode) WithPool(p *procpool.Pool) harness.Driver { o.pool = p; return o }

func (OpenCode) ProcessNames() []string { return []string{"opencode"} }
func (OpenCode) LatestVersion(ctx context.Context) string {
	return update.NPMLatest(ctx, "opencode-ai")
}
func (o OpenCode) IsControlProcess(command string) bool {
	return strings.Contains(command, o.ID()+" serve --hostname 127.0.0.1 --port 0")
}

func (o OpenCode) Commands(p harness.Paths, dir string) (commands, skills []harness.Entry) {
	home := p.Home
	for _, root := range []string{filepath.Join(home, ".config", "opencode", "command"), filepath.Join(dir, ".opencode", "command")} {
		commands = append(commands, kit.MarkdownEntries(root, "/")...)
	}
	for _, root := range []string{o.SkillDir(p).Dir, filepath.Join(p.Dir("claude"), "skills"), filepath.Join(dir, ".opencode", "skills")} {
		skills = append(skills, kit.SkillEntries(root, "$")...)
	}
	return
}

func (OpenCode) SkillDir(p harness.Paths) harness.SkillLocation {
	return harness.SkillLocation{Dir: filepath.Join(p.Home, ".config", "opencode", "skills")}
}
