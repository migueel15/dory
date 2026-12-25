package signals

import (
	"context"
	"errors"
	"log"
	"slices"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/github"
	"github.com/migueel15/dory/internal/relay"
)

// hookEvents are the events of the webhook created in GitHub.
var hookEvents = []string{"issues", "pull_request", "issue_comment", "pull_request_review", "pull_request_review_comment",
	"push", "workflow_run", "workflow_job", "check_run", "check_suite", "status"}

func (s *Service) registered(ctx context.Context, repo string) (string, error) {
	if s.opts.GitHub == nil {
		return "", github.ErrUnconfigured
	}
	repos, err := s.opts.GitHub.Repositories(ctx)
	if err != nil {
		return "", err
	}
	for _, r := range repos {
		if strings.EqualFold(r, repo) {
			return r, nil
		}
	}
	return "", github.ErrUnknownRepo
}

// Repos tells how every followed repository is received.
func (s *Service) Repos(ctx context.Context) ([]RepoStatus, error) {
	out := []RepoStatus{}
	if s.opts.GitHub == nil {
		return out, nil
	}
	repos, err := s.opts.GitHub.Repositories(ctx)
	if err != nil {
		return nil, err
	}
	list := s.webhooks(ctx)
	for _, r := range repos {
		out = append(out, s.status(ctx, list, r))
	}
	return out, nil
}

func (s *Service) status(ctx context.Context, list []data.RelayWebhook, repo string) RepoStatus {
	key := strings.ToLower(repo)
	st := RepoStatus{Repo: key, Hook: "none", Mode: ViaPoll}
	if s.relayed(ctx, list, repo) {
		st.Mode = ViaRelay
	}
	h, ok := repoHook(list, repo)
	if ok {
		st.WebhookID, st.Hook = h.ID, "manual"
		if _, delivered, _ := s.load(ctx, "hooked:"+h.ID); delivered || h.ExternalID != "" {
			st.Hook = "active"
		}
	}
	e, _, err := s.load(ctx, "repo-error:"+key)
	if err != nil {
		log.Printf("signals: error of %s: %v", key, err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if e != "" {
		st.Error = e
		if ok {
			st.Hook = "failed"
		}
	} else {
		st.Error = s.syncErr[key]
	}
	if at, ok := s.lastSync[key]; ok {
		st.LastSyncAt = &at
	}
	return st
}

// setRepoError is kept on disk: after a restart GitHub still has the old secret.
func (s *Service) setRepoError(ctx context.Context, repo, message string) {
	if err := s.save(ctx, "repo-error:"+strings.ToLower(repo), message); err != nil {
		log.Printf("signals: save error of %s: %v", repo, err)
	}
}

// NeedsWebhook reports whether repo is registered in Dory, a relay is
// configured, and the repository does not have a GitHub webhook yet.
func (s *Service) NeedsWebhook(ctx context.Context, repo string) bool {
	if s.relay == nil || !s.relay.Configured(ctx) || s.opts.GitHub.ReadOnly {
		return false
	}
	repo, err := s.registered(ctx, repo)
	if err != nil {
		return false
	}
	list, err := s.relay.Webhooks(ctx)
	if err != nil {
		return false
	}
	_, ok := repoHook(list, repo)
	return !ok
}

// ConnectRepo creates the webhook of a repository in the relay and in GitHub.
// Without permission the user creates the GitHub side by hand.
func (s *Service) ConnectRepo(ctx context.Context, repo string) (ConnectResult, error) {
	var out ConnectResult
	repo, err := s.registered(ctx, repo)
	if err != nil {
		return out, err
	}
	if s.relay == nil || !s.relay.Configured(ctx) {
		return out, apperr.New(apperr.Conflict, "Todavía no hay un relay: créalo en Ajustes")
	}
	if s.opts.GitHub.ReadOnly {
		return out, github.ErrReadOnly
	}
	list, err := s.relay.Webhooks(ctx)
	if err != nil {
		return out, err
	}
	h, ok := repoHook(list, repo)
	id, secret, created := h.ID, "", false
	if !ok {
		w, err := s.relay.CreateWebhook(ctx, relay.WebhookInput{Name: "GitHub " + repo, Kind: relay.KindGitHub, Repo: repo})
		if err != nil {
			return out, err
		}
		id, secret, created = w.Webhook.ID, w.Secret, true
	} else if value, have, err := s.relay.Secret(ctx, id); err != nil {
		return out, err
	} else if have {
		secret = value
	} else if h.ExternalID == "" {
		// Nobody can use a secret this node cannot read and GitHub never got.
		w, err := s.relay.Rotate(ctx, id, true)
		if err != nil {
			return out, err
		}
		secret, created = w.Secret, true
	}
	target, err := s.relay.WebhookURL(ctx, id)
	if err != nil {
		return out, err
	}
	s.setRepoError(ctx, repo, "")
	message := ""
	if secret != "" {
		external, err := s.opts.GitHub.EnsureHook(ctx, repo, target, secret, hookEvents)
		switch {
		case err == nil:
			if err := s.relay.SetExternalID(ctx, id, external); err != nil {
				return out, err
			}
		case errors.Is(err, github.ErrHookDenied):
			out.URL, out.Events = target, slices.Clone(hookEvents)
			if created {
				out.Secret = secret
			} else {
				message = "Rota el secreto en Ajustes para copiarlo en GitHub"
			}
		default:
			log.Printf("signals: hook of %s: %v", repo, err)
			s.setRepoError(ctx, repo, "No se pudo crear el webhook en GitHub: reintenta")
		}
	}
	list, err = s.relay.Webhooks(ctx)
	if err != nil {
		return out, err
	}
	out.Status = s.status(ctx, list, repo)
	if message != "" {
		out.Status.Error = message
	}
	s.InterestsChanged()
	s.notify()
	return out, nil
}

// DisconnectRepo removes the hook Dory created and the relay webhook. A hook
// made by hand stays in GitHub.
func (s *Service) DisconnectRepo(ctx context.Context, repo string) error {
	repo, err := s.registered(ctx, repo)
	if err != nil {
		return err
	}
	h, ok := repoHook(s.webhooks(ctx), repo)
	if !ok {
		return apperr.New(apperr.NotFound, "Ese repositorio no está conectado")
	}
	if h.ExternalID != "" {
		if err := s.opts.GitHub.DeleteHook(ctx, repo, h.ExternalID); err != nil {
			return err
		}
	}
	if err := s.relay.DeleteWebhook(ctx, h.ID); err != nil {
		return err
	}
	s.setRepoError(ctx, repo, "")
	s.InterestsChanged()
	s.notify()
	return nil
}

// onRotate gives GitHub the new secret of a hook Dory created.
func (s *Service) onRotate(ctx context.Context, h data.RelayWebhook, target, secret string) {
	if h.Kind != relay.KindGitHub || h.ExternalID == "" || s.opts.GitHub == nil {
		return
	}
	message := ""
	if err := s.opts.GitHub.UpdateHook(ctx, h.Repo, h.ExternalID, target, secret, hookEvents); err != nil {
		log.Printf("signals: rotate hook of %s: %v", h.Repo, err)
		message = "GitHub conserva el secreto anterior: vuelve a conectar el repositorio"
	}
	s.setRepoError(ctx, h.Repo, message)
	s.notify()
}

// onDelete removes the hook Dory created in GitHub. The webhook is already
// gone, so a failure only leaves a hook that gets rejected.
func (s *Service) onDelete(ctx context.Context, h data.RelayWebhook) {
	if h.Kind != relay.KindGitHub || s.opts.GitHub == nil {
		return
	}
	if err := s.opts.GitHub.DeleteHook(ctx, h.Repo, h.ExternalID); err != nil {
		log.Printf("signals: delete hook of %s: %v", h.Repo, err)
	}
	s.InterestsChanged()
	s.notify()
}
