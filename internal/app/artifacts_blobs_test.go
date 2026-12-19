package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/data"
)

func testArtifacts(t *testing.T) *Artifacts {
	t.Helper()
	return &Artifacts{Store: openAppStore(t), DataDir: t.TempDir()}
}

func TestPDFBlobSaveReadFetchAndPurge(t *testing.T) {
	ctx := context.Background()
	a := testArtifacts(t)

	// Reject non-PDF
	if _, _, err := a.SavePDFBlob([]byte("not a pdf")); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for non-PDF, got %v", err)
	}

	pdfBytes := []byte("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n")
	hash, size, err := a.SavePDFBlob(pdfBytes)
	if err != nil {
		t.Fatalf("SavePDFBlob: %v", err)
	}
	if size != int64(len(pdfBytes)) {
		t.Fatalf("size = %d, want %d", size, len(pdfBytes))
	}

	got, err := a.ReadLocalPDFBlob(hash)
	if err != nil || string(got) != string(pdfBytes) {
		t.Fatalf("ReadLocalPDFBlob: err=%v len=%d", err, len(got))
	}

	// Fetch from peer on a second node
	b := testArtifacts(t)
	b.FetchBlob = func(_ context.Context, h string) ([]byte, error) {
		if h == hash {
			return pdfBytes, nil
		}
		return nil, data.ErrNotFound
	}
	fetched, err := b.ReadPDFBlob(ctx, hash)
	if err != nil || string(fetched) != string(pdfBytes) {
		t.Fatalf("ReadPDFBlob from peer: err=%v len=%d", err, len(fetched))
	}
	// Now cached locally
	b.FetchBlob = nil
	if _, err := b.ReadLocalPDFBlob(hash); err != nil {
		t.Fatalf("expected cached blob locally: %v", err)
	}

	// Checksum mismatch is rejected
	c := testArtifacts(t)
	badHash := hex.EncodeToString(sha256.New().Sum(nil))
	c.FetchBlob = func(_ context.Context, _ string) ([]byte, error) { return pdfBytes, nil }
	if _, err := c.ReadPDFBlob(ctx, badHash); err == nil {
		t.Fatalf("expected checksum mismatch error")
	}

	// Create pdf artifact and test PurgeUnusedPDFBlobs
	meta, err := json.Marshal(PDFMetadata{Blob: hash, Size: size, FileName: "slides.pdf", Pages: 2})
	if err != nil {
		t.Fatal(err)
	}
	art, err := a.Create(ctx, NewArtifact{Kind: "pdf", Title: "Slides", Body: "<!-- page 1 -->\nHello\n\n<!-- page 2 -->\nWorld", Metadata: meta, Author: "user"})
	if err != nil {
		t.Fatalf("Create pdf artifact: %v", err)
	}
	// Save an orphan blob
	orphanBytes := []byte("%PDF-1.4\norphan\n%%EOF\n")
	orphanHash, _, err := a.SavePDFBlob(orphanBytes)
	if err != nil {
		t.Fatal(err)
	}
	// A fresh upload waits for the artifact that will use it.
	if err := a.PurgeUnusedPDFBlobs(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ReadLocalPDFBlob(orphanHash); err != nil {
		t.Fatalf("fresh orphan blob should stay within the grace period: %v", err)
	}
	orphanPath, err := a.blobPath(orphanHash)
	if err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-2 * blobGrace)
	if err := os.Chtimes(orphanPath, old, old); err != nil {
		t.Fatal(err)
	}
	usedPath, err := a.blobPath(hash)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(usedPath, old, old); err != nil {
		t.Fatal(err)
	}
	if err := a.PurgeUnusedPDFBlobs(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ReadLocalPDFBlob(hash); err != nil {
		t.Fatalf("used blob should remain: %v", err)
	}
	if _, err := a.ReadLocalPDFBlob(orphanHash); !errors.Is(err, data.ErrNotFound) {
		t.Fatalf("orphan blob should be removed, got %v", err)
	}
	// PDFBlobPath
	p, parsedMeta, err := a.PDFBlobPath(ctx, art.ID)
	if err != nil {
		t.Fatalf("PDFBlobPath: %v", err)
	}
	if parsedMeta.Pages != 2 || filepath.Base(p) != hash+".pdf" {
		t.Fatalf("unexpected path=%q meta=%+v", p, parsedMeta)
	}
	if _, err := os.Stat(p); err != nil {
		t.Fatalf("blob file missing: %v", err)
	}
}

func TestPagesExtraction(t *testing.T) {
	const first = "<!-- page 1 -->\nFirst page"
	const second = "<!-- page 2 -->\nSecond page"
	const third = "<!-- page 3 -->\nThird page"
	const body = first + "\n\n" + second + "\n\n" + third
	for _, tc := range []struct{ spec, want string }{
		{"2", second},
		{"1,3", first + "\n\n" + third},
		{"2-3", second + "\n\n" + third},
	} {
		if got, err := Pages(body, tc.spec); err != nil || got != tc.want {
			t.Errorf("Pages(%q) = %q, %v; want %q", tc.spec, got, err, tc.want)
		}
	}
	if _, err := Pages(body, "99"); !errors.Is(err, data.ErrNotFound) {
		t.Fatalf("expected ErrNotFound for page 99, got %v", err)
	}
}
