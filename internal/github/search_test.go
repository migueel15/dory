package github

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestSearchScopesStatesAndPartialErrors(t *testing.T) {
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query().Get("q")
		if !strings.Contains(q, "repo:owner/repo") || strings.Contains(q, "repo:evil") {
			t.Errorf("unsafe scope: %q", q)
		}
		if strings.Contains(q, "is:open") {
			fmt.Fprintf(w, `{"items":[{"repository_url":%q,"number":1,"title":"draft","state":"open","draft":true,"pull_request":{}},{"repository_url":%q,"number":9,"title":"foreign","state":"open"}],"incomplete_results":false}`, server.URL+"/repos/owner/repo", server.URL+"/repos/evil/repo")
		} else {
			fmt.Fprintf(w, `{"items":[{"repository_url":%q,"number":2,"title":"merged","state":"closed","pull_request":{"merged_at":"2026-01-01"}}],"incomplete_results":true}`, server.URL+"/repos/owner/repo")
		}
	}))
	defer server.Close()
	c := New(func(context.Context) (map[string]string, error) {
		return map[string]string{"https://github.com/owner/repo.git": "p"}, nil
	}, NewAuth(t.TempDir()+"/token", func(context.Context) string { return "t" }))
	c.Base = server.URL
	c.HTTP = server.Client()
	got, err := c.Search(context.Background(), `hola repo:evil`, SearchScope{})
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Items) != 2 || got.Items[0].State != "draft" || got.Items[1].State != "merged" || !got.Incomplete {
		t.Fatalf("unexpected result: %+v", got)
	}
}

func TestSearchNumberAndFailure(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/a/one/issues/12":
			fmt.Fprint(w, `{"number":12,"title":"issue","state":"open"}`)
		case "/repos/b/two/issues/12":
			http.Error(w, "unavailable", http.StatusTooManyRequests)
		default:
			t.Errorf("unexpected request: %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	c := New(func(context.Context) (map[string]string, error) {
		return map[string]string{"https://github.com/a/one": "p", "https://github.com/b/two": "p"}, nil
	}, NewAuth(t.TempDir()+"/token", func(context.Context) string { return "t" }))
	c.Base = server.URL
	c.HTTP = server.Client()
	got, err := c.Search(context.Background(), "#12", SearchScope{})
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Items) != 1 || got.Items[0].Kind != "issues" || !got.Incomplete {
		t.Fatalf("unexpected result: %+v", got)
	}
}

// Every request waits for another one: in sequence, the search would never end.
func TestSearchAsksInParallel(t *testing.T) {
	both := make(chan struct{}, 2)
	var arrived atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if arrived.Add(1) == 2 {
			both <- struct{}{}
			both <- struct{}{}
		}
		select {
		case <-both:
		case <-time.After(5 * time.Second):
			t.Error("the requests did not overlap")
		}
		fmt.Fprint(w, `{"items":[]}`)
	}))
	defer server.Close()
	c := New(func(context.Context) (map[string]string, error) {
		return map[string]string{"https://github.com/a/one": "p"}, nil
	}, NewAuth(t.TempDir()+"/token", func(context.Context) string { return "t" }))
	c.Base = server.URL
	c.HTTP = server.Client()
	if got, err := c.Search(context.Background(), "selector", SearchScope{}); err != nil || got.Incomplete {
		t.Fatalf("got %+v, %v", got, err)
	}
}

func TestSearchAsksOncePerState(t *testing.T) {
	var asked atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		fmt.Fprint(w, `{"items":[]}`)
	}))
	defer server.Close()
	repos := map[string]string{}
	for i := range 12 {
		repos[fmt.Sprintf("https://github.com/a/r%d", i)] = "p"
	}
	c := New(func(context.Context) (map[string]string, error) { return repos, nil },
		NewAuth(t.TempDir()+"/token", func(context.Context) string { return "t" }))
	c.Base = server.URL
	c.HTTP = server.Client()
	if _, err := c.Search(context.Background(), "selector", SearchScope{}); err != nil || asked.Load() != 2 {
		t.Fatalf("asked %d times, %v; want one for open and one for closed", asked.Load(), err)
	}
}

func TestSearchClosedOfProject(t *testing.T) {
	var queries []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		queries = append(queries, r.URL.Query().Get("q"))
		fmt.Fprint(w, `{"items":[]}`)
	}))
	defer server.Close()
	c := New(func(context.Context) (map[string]string, error) {
		return map[string]string{"https://github.com/a/one": "p1", "https://github.com/b/two": "p2"}, nil
	}, NewAuth(t.TempDir()+"/token", func(context.Context) string { return "t" }))
	c.Base = server.URL
	c.HTTP = server.Client()
	got, err := c.Search(context.Background(), "selector", SearchScope{Project: "p2", Closed: true})
	if err != nil {
		t.Fatal(err)
	}
	if want := `repo:b/two is:closed in:title "selector"`; len(queries) != 1 || queries[0] != want {
		t.Fatalf("queries = %q, want only %q", queries, want)
	}
	if got.Items == nil {
		t.Fatal("no matches must be an empty list, not null")
	}
}

func TestRefState(t *testing.T) {
	bodies := map[string]string{
		"/repos/a/one/issues/1": `{"number":1,"state":"closed","pull_request":{"merged_at":"2026-01-01"}}`,
		"/repos/a/one/issues/2": `{"number":2,"state":"closed","pull_request":{"merged_at":null}}`,
		"/repos/a/one/issues/3": `{"number":3,"state":"closed","state_reason":"completed"}`,
		"/repos/a/one/issues/4": `{"number":4,"state":"closed","state_reason":"not_planned"}`,
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if body, ok := bodies[r.URL.Path]; ok {
			fmt.Fprint(w, body)
			return
		}
		http.NotFound(w, r)
	}))
	defer server.Close()
	c := New(func(context.Context) (map[string]string, error) {
		return map[string]string{"https://github.com/a/one": "p"}, nil
	}, NewAuth(t.TempDir()+"/token", func(context.Context) string { return "t" }))
	c.Base = server.URL
	c.HTTP = server.Client()
	for number, want := range map[int]string{1: "pulls merged", 2: "pulls closed", 3: "issues closed", 4: "issues not_planned"} {
		got, err := c.Ref(context.Background(), "a/one", number)
		if err != nil {
			t.Fatal(err)
		}
		if state := got.Kind + " " + got.State; state != want {
			t.Errorf("#%d = %q, want %q", number, state, want)
		}
	}
	if _, err := c.Ref(context.Background(), "a/one", 5); err == nil {
		t.Error("a missing reference must fail")
	}
	if _, err := c.Ref(context.Background(), "evil/repo", 1); err == nil {
		t.Error("a repository that is not followed must fail")
	}
}
