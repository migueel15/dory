package kit

import "testing"

func TestDoryMessage(t *testing.T) {
	for _, text := range []string{
		"<dory-context something>",
		"<dory-plan something>",
		"<thread_state>\n- Branch main.\n</thread_state>",
		"<thread_state_update>\n- Branch main.\n</thread_state_update>",
	} {
		if !DoryMessage(text) {
			t.Errorf("DoryMessage(%q) = false, want true", text)
		}
	}
	for _, text := range []string{
		"hola",
		"<thread_state_other>\n",
		"<dory-context",
	} {
		if DoryMessage(text) {
			t.Errorf("DoryMessage(%q) = true, want false", text)
		}
	}
}
