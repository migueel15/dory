package app

import (
	"context"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/runtime"
)

type quotaFailModel struct {
	calls int
}

func (q *quotaFailModel) TitleModel() runtime.TitleModel {
	return runtime.TitleModel{Provider: "codex", Model: "gpt-5-mini"}
}

func (q *quotaFailModel) OneShot(ctx context.Context, provider, model, prompt string) (string, error) {
	q.calls++
	return "", runtime.ErrUsageLimit
}

func TestProvisionalBranchReadableAndUnique(t *testing.T) {
	got := ProvisionalBranch("Mejorar arranque de hilos", "", "67d17335-19e8-4ce1-97f5-4695c18455a5")
	if !strings.HasPrefix(got, "dory/mejorar-arranque-de-hilos-67d17335") {
		t.Fatalf("unexpected provisional branch: %q", got)
	}
	fallback := ProvisionalBranch("!!!", "", "67d17335-19e8-4ce1-97f5-4695c18455a5")
	if fallback != "dory/hilo-67d17335" {
		t.Fatalf("unexpected fallback provisional branch: %q", fallback)
	}
}

func TestCombinedDetailedPreservesUsageLimit(t *testing.T) {
	model := &quotaFailModel{}
	namer := ModelBranchNamer{Runtime: model}
	res := namer.CombinedDetailed(context.Background(), BranchModeConventional, "", BranchContext{
		Title: "Arranque en paralelo",
		Text:  "Mejorar el arranque de hilos",
	})
	if res.OK {
		t.Fatal("expected CombinedDetailed to fail on usage limit")
	}
	if !res.UsageLimit {
		t.Fatal("expected UsageLimit=true")
	}
	if model.calls != 1 {
		t.Fatalf("expected exactly 1 call, got %d", model.calls)
	}
}
