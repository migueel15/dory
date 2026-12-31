package automation

import (
	"context"
	"slices"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/runtime"
)

type FormQuery struct {
	NodeID         string `json:"node_id,omitempty" jsonschema:"Include providers, models and efforts on this destination node"`
	IncludeThreads bool   `json:"include_threads,omitempty" jsonschema:"Include active thread IDs and titles. For a narrower search use list_threads."`
}

type choice struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type providerChoice struct {
	choice
	Models []runtime.Model `json:"models"`
}

type Choices struct {
	Nodes     []Node           `json:"nodes"`
	Projects  []choice         `json:"projects"`
	Groups    []choice         `json:"groups"`
	Webhooks  []choice         `json:"webhooks"`
	Threads   []choice         `json:"threads,omitempty"`
	Providers []providerChoice `json:"providers,omitempty"`
}

// FormOptions exposes only picker values. In particular, relay secrets and
// provider account settings must not be copied to the calling thread.
func (s *Service) FormOptions(ctx context.Context, actor Actor, q FormQuery) (Choices, error) {
	var out Choices
	if err := actor.RequireFullAccess(); err != nil {
		return out, err
	}
	out.Nodes = s.Nodes(ctx)
	projects, err := s.Store.Projects().ListAll(ctx, data.Filter{})
	if err != nil {
		return out, err
	}
	for _, p := range projects {
		out.Projects = append(out.Projects, choice{p.ID, p.Name})
	}
	hooks, err := s.Store.RelayWebhooks().ListAll(ctx, data.Filter{Fields: map[string]any{"kind": "generic"}})
	if err != nil {
		return out, err
	}
	for _, h := range hooks {
		out.Webhooks = append(out.Webhooks, choice{h.ID, h.Name})
	}
	groups, err := s.Threads.ManageGroups(ctx, s.Store, app.ThreadGroupAction{Action: "list"})
	if err != nil {
		return out, err
	}
	for _, g := range groups {
		if !g.Archived && !g.Retired {
			out.Groups = append(out.Groups, choice{g.ID, g.Name})
		}
	}
	if q.IncludeThreads {
		threads, err := s.Store.Threads().ListAll(ctx, data.Filter{})
		if err != nil {
			return out, err
		}
		for _, t := range threads {
			out.Threads = append(out.Threads, choice{t.ID, t.Title})
		}
	}
	if q.NodeID == "" {
		return out, nil
	}
	var providers []runtime.Status
	switch {
	case q.NodeID == "local" || q.NodeID == s.Node:
		providers = s.Runtime.Providers(ctx)
	case !slices.ContainsFunc(out.Nodes, func(n Node) bool { return n.ID == q.NodeID }):
		return out, invalid("La máquina elegida no existe")
	default:
		if err := s.Peers.Call(ctx, q.NodeID, "GET", "/api/nodes/local/providers", nil, &providers); err != nil {
			return out, err
		}
	}
	for _, p := range providers {
		if !p.Installed || !p.Enabled {
			continue
		}
		option := providerChoice{choice: choice{p.ID, p.Name}}
		seen := map[string]bool{}
		for _, m := range p.Models {
			id := m.ResolvedModel
			if id == "" {
				id = m.Slug
			}
			if m.Slug != "" && m.Slug != "default" && !seen[id] {
				option.Models = append(option.Models, m)
				seen[id] = true
			}
		}
		if len(option.Models) > 0 {
			out.Providers = append(out.Providers, option)
		}
	}
	return out, nil
}
