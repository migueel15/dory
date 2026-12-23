package runtime

import (
	"context"
	"testing"
)

func TestHasFileReferenceWithSpaces(t *testing.T) {
	m, _ := manager(t)
	ctx := context.Background()

	cases := []struct {
		name     string
		threadID string
		text     string
		path     string
		want     bool
	}{
		{
			name:     "percent-encoded file URL",
			threadID: "t-encoded",
			text:     "Revisa [archivo](file:///home/user/Carpeta%20Uno/archivo.md) por favor.",
			path:     "/home/user/Carpeta Uno/archivo.md",
			want:     true,
		},
		{
			name:     "angle-bracketed file URL with literal spaces",
			threadID: "t-angle",
			text:     "Revisa [archivo](<file:///home/user/Carpeta Uno/archivo.md>) por favor.",
			path:     "/home/user/Carpeta Uno/archivo.md",
			want:     true,
		},
		{
			name:     "windows percent-encoded with line range",
			threadID: "t-win-encoded",
			text:     "Mira [doc](file:///C:/Users/foo/Documento%20de%20prueba.md#L10-L20).",
			path:     "C:/Users/foo/Documento de prueba.md",
			want:     true,
		},
		{
			name:     "windows angle-bracketed with colon line range",
			threadID: "t-win-angle",
			text:     "Mira [doc](<file:///C:/Users/foo/Documento de prueba.md:10-20>).",
			path:     "C:/Users/foo/Documento de prueba.md",
			want:     true,
		},
		{
			name:     "does not match prefix of longer path",
			threadID: "t-prefix",
			text:     "Mira [doc](<file:///home/user/Carpeta Uno/archivo.md.bak>).",
			path:     "/home/user/Carpeta Uno/archivo.md",
			want:     false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := m.db.ExecContext(ctx,
				"INSERT INTO threads (id, node_id, provider, title, created_at, updated_at) VALUES (?, 'local', 'claude', '', 1, 1)",
				tc.threadID,
			)
			if err != nil {
				t.Fatalf("insert thread: %v", err)
			}
			_, err = m.db.ExecContext(ctx,
				"INSERT INTO thread_messages (id, thread_id, role, text, created_at, updated_at) VALUES (?, ?, 'assistant', ?, 1, 1)",
				tc.threadID+"-msg", tc.threadID, tc.text,
			)
			if err != nil {
				t.Fatalf("insert message: %v", err)
			}
			got, err := m.HasFileReference(ctx, tc.threadID, tc.path)
			if err != nil {
				t.Fatalf("HasFileReference: %v", err)
			}
			if got != tc.want {
				t.Fatalf("HasFileReference(%q) = %v, want %v", tc.path, got, tc.want)
			}
		})
	}
}
