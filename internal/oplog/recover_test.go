package oplog

import "testing"

// A node that stored artifact operations before knowing the entity gets their
// rows once its schema has it.
func TestRecoverMaterializesStoredOps(t *testing.T) {
	db, l := node(t)
	write(t, l, "artifact", "a1", map[string]any{"title": "Notas"})
	write(t, l, "artifact_link", "a1/t1", map[string]any{"created_at": "2026-01-01T00:00:00Z"})
	if _, err := db.Exec(`DELETE FROM artifacts; DELETE FROM artifact_links`); err != nil {
		t.Fatal(err)
	}
	if err := l.Recover(t.Context(), "artifact", "artifact_link"); err != nil {
		t.Fatal(err)
	}
	var title, thread string
	if err := db.QueryRow(`SELECT a.title, l.thread_id FROM artifacts a JOIN artifact_links l ON l.artifact_id = a.id`).Scan(&title, &thread); err != nil || title != "Notas" || thread != "t1" {
		t.Fatalf("recovered %q %q: %v", title, thread, err)
	}
}
