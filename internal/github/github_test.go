package github

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestParseRemote(t *testing.T) {
	for in, want := range map[string]string{
		"https://github.com/migueel15/dory.git": "migueel15/dory",
		"git@github.com:migueel15/dory.git":     "migueel15/dory",
		"https://github.com/a/b.c":              "a/b.c",
		"https://gitlab.com/a/b":                "",
	} {
		got, ok := ParseRemote(in)
		if got != want || ok != (want != "") {
			t.Errorf("%s: got %q %v", in, got, ok)
		}
	}
}

func TestValidate(t *testing.T) {
	cases := []struct {
		kind string
		a    Action
		ok   bool
	}{
		{"pulls", Action{Type: "approve"}, true},
		{"issues", Action{Type: "approve"}, false},
		{"issues", Action{Type: "comment", Body: " "}, false},
		{"issues", Action{Type: "close_issue"}, true},
		{"issues", Action{Type: "close_issue", Method: "NOT_PLANNED"}, true},
		{"issues", Action{Type: "close_issue", Method: "DUPLICATE"}, false},
		{"issues", Action{Type: "edit_issue", Title: " "}, false},
		{"issues", Action{Type: "edit_issue", Title: "Nuevo"}, true},
		{"pulls", Action{Type: "edit_issue", Title: "Nuevo"}, false},
		{"issues", Action{Type: "assign", UserIDs: []string{"U1"}}, true},
		{"issues", Action{Type: "assign"}, false},
		{"pulls", Action{Type: "merge"}, true},
		{"pulls", Action{Type: "merge", Method: "SQUASH"}, true},
		{"pulls", Action{Type: "merge", Method: "FAST_FORWARD"}, false},
		{"pulls", Action{Type: "delete"}, false},
	}
	for _, c := range cases {
		if err := validate(c.kind, c.a); (err == nil) != c.ok {
			t.Errorf("%+v: %v", c, err)
		}
	}
}

func TestPickMergeMethod(t *testing.T) {
	cases := []struct {
		squash, merge, rebase bool
		want                  string
	}{
		{true, true, true, "SQUASH"},
		{false, true, true, "MERGE"},
		{false, false, true, "REBASE"},
		{false, false, false, "SQUASH"},
	}
	for _, c := range cases {
		if got := pickMergeMethod(c.squash, c.merge, c.rebase); got != c.want {
			t.Errorf("pickMergeMethod(%v,%v,%v) = %q, want %q", c.squash, c.merge, c.rebase, got, c.want)
		}
	}
}

func TestUnique(t *testing.T) {
	got := unique(map[string]string{"acme/app": "local", "Acme/app": "team", "octocat/hello-world": "demo"})
	want := map[string]string{"Acme/app": "team", "octocat/hello-world": "demo"}
	if len(got) != len(want) {
		t.Fatalf("got %v", got)
	}
	for k, v := range want {
		if got[k] != v {
			t.Fatalf("got %v", got)
		}
	}
}

func TestCountChecks(t *testing.T) {
	passed, failed, pending := countChecks(
		[]stateCount{{"SUCCESS", 8}, {"SKIPPED", 1}, {"FAILURE", 2}, {"IN_PROGRESS", 3}, {"QUEUED", 1}},
		[]stateCount{{"SUCCESS", 1}, {"ERROR", 1}, {"PENDING", 2}},
	)
	if passed != 10 || failed != 3 || pending != 6 {
		t.Fatalf("got %d passed, %d failed, %d pending", passed, failed, pending)
	}
}

func TestResolveRepoCaseInsensitive(t *testing.T) {
	auth := NewAuth("", func(context.Context) string { return "tok" })
	c := New(func(context.Context) (map[string]string, error) {
		return map[string]string{"https://github.com/bancosol-tfg/intranet": "proj-1"}, nil
	}, auth)

	name, project, err := c.resolveRepo(context.Background(), "Bancosol-TFG/intranet")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if name != "bancosol-tfg/intranet" || project != "proj-1" {
		t.Fatalf("got (%q, %q), want (%q, %q)", name, project, "bancosol-tfg/intranet", "proj-1")
	}

	if _, _, err := c.resolveRepo(context.Background(), "other/repo"); !errors.Is(err, ErrUnknownRepo) {
		t.Fatalf("got %v, want ErrUnknownRepo", err)
	}
}

func TestDetailNotFound(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":{"viewer":{"login":"miguel"},"repository":{"issue":null,"pullRequest":null}}}`))
	}))
	defer srv.Close()

	auth := NewAuth("", func(context.Context) string { return "tok" })
	c := New(func(context.Context) (map[string]string, error) {
		return map[string]string{"https://github.com/bancosol-tfg/intranet": "proj-1"}, nil
	}, auth)
	c.Base = srv.URL

	for _, kind := range []string{"issues", "pulls"} {
		if _, err := c.Detail(context.Background(), "Bancosol-TFG/intranet", kind, 999); !errors.Is(err, ErrNotFound) {
			t.Fatalf("%s: got %v, want ErrNotFound", kind, err)
		}
	}
}
