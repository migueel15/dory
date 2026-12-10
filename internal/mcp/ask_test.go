package mcp

import (
	"testing"

	"github.com/migueel15/dory/internal/runtime"
)

func TestAskInputQuestionsSkipsRepeatedQuestion(t *testing.T) {
	repeated := askInput{Question: "¿Qué prefieres?", Questions: []runtime.Question{{Header: "Estilo", Question: "¿Qué prefieres? "}}}
	if qs := repeated.questions(); len(qs) != 1 || qs[0].Header != "Estilo" {
		t.Fatalf("repeated question: %+v", qs)
	}
	distinct := askInput{Question: "¿Cuándo?", Questions: []runtime.Question{{Question: "¿Dónde?"}}}
	if qs := distinct.questions(); len(qs) != 2 || qs[0].Question != "¿Cuándo?" {
		t.Fatalf("distinct questions: %+v", qs)
	}
}
