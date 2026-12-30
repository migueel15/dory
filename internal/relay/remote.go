package relay

import (
	"context"
	"net/http"
	"slices"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/cloudflare"
	"github.com/migueel15/dory/internal/data"
)

// An update can run on another node: the owner, to deploy a new version, or one
// that becomes the owner. That node
// exchanges the consent, creates the administration credential and keeps it;
// this one only opens the consent, hands over its return and shows the progress.

const (
	remoteTimeout = 10 * time.Second
	cancelTimeout = 5 * time.Second
)

// Tests shorten them.
var (
	remotePoll  = time.Second
	remoteGrace = 30 * time.Second // without an answer before giving up
)

// catchReturn listens for the consent return; tests replace it.
var catchReturn = cloudflare.Catch

// remoteNode is the node running the current operation, "" when it is this one
// or there is none left to act on.
func (s *Service) remoteNode() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.setup == nil || s.setup.State == SetupDone {
		return ""
	}
	return s.setup.Node
}

// releaseKey identifies what a node deployed.
func releaseKey(r data.Relay) string { return r.OwnerNode + "\n" + r.WorkerVersion }

// askOwner learns whether the owner brings another version of the Worker. The
// last answer stays while the owner is unreachable.
func (s *Service) askOwner(ctx context.Context, r data.Relay) {
	if s.opts.Call == nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, remoteTimeout)
	defer cancel()
	var v View
	if err := s.opts.Call(ctx, r.OwnerNode, http.MethodGet, "/api/relay", nil, &v); err != nil || !v.IsOwner || v.Version != r.WorkerVersion {
		return
	}
	next := ""
	if v.UpdateAvailable {
		next = releaseKey(r)
	}
	s.mu.Lock()
	changed := s.ownerUpdate != next
	s.ownerUpdate = next
	s.mu.Unlock()
	if changed {
		s.notify()
	}
}

func (s *Service) beginRemote(ctx, runCtx context.Context, cancel context.CancelFunc, gen int, node string) (Setup, error) {
	var remote Setup
	if err := s.opts.Call(ctx, node, http.MethodPost, "/api/relay/setup", SetupRequest{Action: ActionUpdate}, &remote); err != nil {
		cancel()
		s.mu.Lock()
		if s.generation == gen {
			s.setup = nil
		}
		s.mu.Unlock()
		s.notify()
		if e := apperr.As(err); e != nil && e.Code != apperr.Unreachable {
			return Setup{}, err
		}
		return Setup{}, apperr.Wrap(apperr.Unreachable, err, "No se pudo contactar con ese nodo: comprueba que está encendido y actualizado")
	}
	stop := catchReturn(func(ctx context.Context, callbackURL string) error {
		return s.completeRemote(ctx, node, callbackURL)
	})
	s.mu.Lock()
	if s.generation != gen {
		// Cancelled or replaced while the other node answered.
		s.mu.Unlock()
		stop()
		s.cancelRemote(node)
		return Setup{}, apperr.New(apperr.Conflict, "Operación cancelada")
	}
	s.cancelSetup = func() { cancel(); stop() }
	s.mu.Unlock()
	remote.Node = node
	s.mirror(gen, remote)
	go func() {
		defer cancel()
		defer stop()
		s.follow(runCtx, gen, node, stop)
	}()
	return remote, nil
}

func (s *Service) completeRemote(ctx context.Context, node, callbackURL string) error {
	return s.opts.Call(ctx, node, http.MethodPost, "/api/relay/setup/complete", map[string]string{"callback_url": callbackURL}, nil)
}

// cancelRemote is best effort: the consent expires on its own.
func (s *Service) cancelRemote(node string) {
	ctx, cancel := context.WithTimeout(context.Background(), cancelTimeout)
	defer cancel()
	_ = s.opts.Call(ctx, node, http.MethodDelete, "/api/relay/setup", nil, nil)
}

// follow copies the progress of the other node until it ends.
func (s *Service) follow(ctx context.Context, gen int, node string, stop func()) {
	last := time.Now()
	for {
		select {
		case <-ctx.Done():
			s.fail(gen, ctx.Err())
			return
		case <-time.After(remotePoll):
		}
		var v View
		callCtx, cancel := context.WithTimeout(ctx, remoteTimeout)
		err := s.opts.Call(callCtx, node, http.MethodGet, "/api/relay", nil, &v)
		cancel()
		switch {
		case err != nil && time.Since(last) < remoteGrace:
			continue
		case err != nil:
			s.fail(gen, apperr.Wrap(apperr.NodeOffline, err, "Se ha perdido la conexión con el nodo. Comprueba quién es el propietario antes de reintentar"))
			return
		case v.Setup == nil:
			s.fail(gen, context.Canceled)
			return
		}
		last = time.Now()
		v.Setup.Node = node
		s.mirror(gen, *v.Setup)
		switch v.Setup.State {
		case SetupAuthorizing:
		case SetupDone, SetupFailed:
			return
		default:
			stop()
		}
	}
}

// mirror shows the state of the other node when it changed.
func (s *Service) mirror(gen int, next Setup) {
	s.mu.Lock()
	if s.generation != gen || s.setup == nil || equalSetup(*s.setup, next) {
		s.mu.Unlock()
		return
	}
	s.setup = &next
	s.mu.Unlock()
	s.notify()
}

func equalSetup(a, b Setup) bool {
	return a.Action == b.Action && a.Node == b.Node && a.State == b.State && a.Step == b.Step &&
		a.AuthURL == b.AuthURL && a.Error == b.Error && slices.Equal(a.Accounts, b.Accounts)
}
