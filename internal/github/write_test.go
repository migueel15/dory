package github

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestReviewPullBlocksSelfApproval(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/user":
			_ = json.NewEncoder(w).Encode(map[string]string{"login": "alice"})
		case "/repos/org/demo/pulls/7":
			_ = json.NewEncoder(w).Encode(map[string]any{"number": 7, "user": map[string]string{"login": "alice"}})
		case "/repos/org/demo/pulls/7/reviews":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"id":1}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	t.Setenv("DORY_GITHUB_TOKEN", "tok")
	c := New(nil, &Auth{})
	c.Base = srv.URL

	err := c.ReviewPull(t.Context(), "org/demo", 7, PullReviewInput{Event: "APPROVE", Body: "LGTM"})
	if err == nil || !strings.Contains(err.Error(), "own pull request") {
		t.Fatalf("expected self-approval error, got %v", err)
	}
	err = c.ReviewPull(t.Context(), "org/demo", 7, PullReviewInput{Event: "COMMENT", Body: "Note"})
	if err != nil {
		t.Fatalf("expected COMMENT to succeed on own PR, got %v", err)
	}
}

func TestCreateIssueAndPull(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/repos/org/demo/issues":
			var in map[string]any
			if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in["title"] != "Bug" || in["body"] != "Desc" {
				t.Errorf("issues request: %v, %v", in, err)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"number": 10, "title": "Bug", "body": "Desc", "state": "open", "html_url": "https://github.com/org/demo/issues/10",
			})
		case r.Method == http.MethodPost && r.URL.Path == "/repos/org/demo/pulls":
			var in map[string]any
			if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in["title"] != "Fix" || in["head"] != "feat/fix" || in["base"] != "main" || in["draft"] != true {
				t.Errorf("pulls request: %v, %v", in, err)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"number": 11, "title": "Fix", "state": "open", "draft": true, "head": map[string]string{"ref": "feat/fix"}, "base": map[string]string{"ref": "main"},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	t.Setenv("DORY_GITHUB_TOKEN", "tok")
	c := New(nil, &Auth{})
	c.Base = srv.URL

	iss, body, err := c.CreateIssue(t.Context(), "org/demo", IssueCreateInput{Title: "Bug", Body: "Desc"})
	if err != nil || iss.Number != 10 || body != "Desc" {
		t.Fatalf("CreateIssue failed: %+v %q %v", iss, body, err)
	}
	pr, err := c.CreatePull(t.Context(), "org/demo", PullCreateInput{Title: "Fix", Head: "feat/fix", Base: "main", Draft: true})
	if err != nil || pr.Number != 11 || !pr.Draft {
		t.Fatalf("CreatePull failed: %+v %v", pr, err)
	}
}

func TestReadOnlyClient(t *testing.T) {
	requests := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/graphql":
			_, _ = w.Write([]byte(`{"data":{}}`))
		case r.Method == http.MethodGet && r.URL.Path == "/repos/org/demo/issues/3":
			_ = json.NewEncoder(w).Encode(map[string]any{"number": 3, "title": "Read", "body": "Body", "state": "open"})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	t.Setenv("DORY_GITHUB_TOKEN", "tok")
	c := New(nil, &Auth{})
	c.Base = srv.URL
	c.ReadOnly = true

	if _, _, err := c.CreateIssue(t.Context(), "org/demo", IssueCreateInput{Title: "Bug"}); !errors.Is(err, ErrReadOnly) {
		t.Fatalf("CreateIssue = %v, want ErrReadOnly", err)
	}
	if err := c.graphql(t.Context(), "  mutation { ping }", nil, &map[string]any{}); !errors.Is(err, ErrReadOnly) {
		t.Fatalf("mutation = %v, want ErrReadOnly", err)
	}
	if requests != 0 {
		t.Fatalf("writes reached the server: %d requests", requests)
	}
	iss, body, err := c.GetIssue(t.Context(), "org/demo", 3)
	if err != nil || iss.Number != 3 || body != "Body" {
		t.Fatalf("GetIssue = %+v %q %v", iss, body, err)
	}
	if requests != 1 {
		t.Fatalf("GetIssue requests = %d, want 1", requests)
	}
}
