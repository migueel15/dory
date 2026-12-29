package antigravity

import (
	"context"
	"errors"
	"os/exec"
	"slices"
	"strings"

	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/acp"
)

// effortOrder are the reasoning levels agy appends to a model id, lowest first.
var effortOrder = []string{"none", "low", "medium", "high", "xhigh", "max"}

// models lists the catalog with "agy models". An ACP session would also list
// it, but agy keeps every session it opens, even an empty one that was closed.
func models(ctx context.Context, bin string) ([]harness.Model, error) {
	out, err := cmdexec.CommandContext(ctx, bin, "models").Output()
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && strings.Contains(strings.ToLower(string(exit.Stderr)), "sign in") {
			return nil, acp.ErrSignedOut
		}
		return nil, err
	}
	list := parseModels(string(out))
	if len(list) == 0 {
		return nil, errors.New("agy models: no models in the answer")
	}
	return list, nil
}

// parseModels reads "slug<TAB>name" lines. agy prints one line per reasoning
// level ("gemini-x-high", "Gemini X (High)"); they become one model with its
// efforts, which is how an ACP session names them.
func parseModels(out string) []harness.Model {
	var list []harness.Model
	index := map[string]int{}
	for line := range strings.Lines(out) {
		slug, name, ok := strings.Cut(strings.TrimSpace(line), "\t")
		slug, name = strings.TrimSpace(slug), strings.TrimSpace(name)
		if !ok || slug == "" || name == "" {
			continue
		}
		slug, name, effort := splitEffort(slug, name)
		i, seen := index[slug]
		if !seen {
			i = len(list)
			index[slug] = i
			list = append(list, harness.Model{Slug: slug, Name: name})
		}
		if effort != "" && !slices.Contains(list[i].Efforts, effort) {
			list[i].Efforts = append(list[i].Efforts, effort)
		}
	}
	for _, m := range list {
		slices.SortFunc(m.Efforts, func(a, b string) int {
			return slices.Index(effortOrder, a) - slices.Index(effortOrder, b)
		})
	}
	return list
}

// splitEffort separates the reasoning level when both the id and the name
// carry it, so a model whose own name ends like a level stays whole.
func splitEffort(slug, name string) (base, label, effort string) {
	for _, e := range effortOrder {
		base, inSlug := strings.CutSuffix(slug, "-"+e)
		label, inName := strings.CutSuffix(strings.ToLower(name), " ("+e+")")
		if inSlug && inName && base != "" && label != "" {
			return base, name[:len(name)-len(e)-3], e
		}
	}
	return slug, name, ""
}
