package relay

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/cloudflare"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/relay/worker"
)

const (
	setupTimeout  = 15 * time.Minute
	healthTimeout = 2 * time.Minute
	scriptPrefix  = "dory-relay-"
)

// healthDelay is the first wait between health checks; tests shorten it.
var healthDelay = time.Second

// scriptTags prove that Dory created a Worker for this relay.
func scriptTags(name string) []string {
	return []string{"dory-relay", "dory-mesh-" + strings.TrimPrefix(name, scriptPrefix)}
}

// BeginSetup asks for consent to create, update or delete the relay. An update
// may run on another node; the node that runs it becomes or stays the owner.
func (s *Service) BeginSetup(ctx context.Context, action, node string) (Setup, error) {
	if node == s.opts.Node {
		node = ""
	}
	if node != "" && action != ActionUpdate {
		return Setup{}, apperr.New(apperr.Invalid, "Solo se puede actualizar el relay desde otro nodo")
	}
	if s.clientID == "" {
		return Setup{}, apperr.New(apperr.Unavailable, "Esta versión de Dory no puede crear relays: falta el identificador OAuth de Cloudflare")
	}
	r, err := s.relay(ctx)
	if err != nil {
		return Setup{}, err
	}
	switch action {
	case ActionCreate:
		if r != nil {
			return Setup{}, apperr.New(apperr.Conflict, "Ya hay un relay: actualízalo o elimínalo")
		}
		if _, err := s.attempt(ctx); err != nil {
			return Setup{}, err
		}
	case ActionUpdate, ActionDelete:
		if r == nil {
			return Setup{}, apperr.New(apperr.Conflict, "Todavía no hay un relay: créalo en Ajustes")
		}
	default:
		return Setup{}, apperr.New(apperr.Invalid, "La acción debe ser create, update o delete")
	}

	s.mu.Lock()
	if s.setup != nil && s.setup.State == SetupDeploying {
		s.mu.Unlock()
		return Setup{}, apperr.New(apperr.InProgress, "Hay una operación en curso en Cloudflare: espera a que termine")
	}
	base := s.ctx
	s.mu.Unlock()
	s.stopSetup()

	runCtx, cancel := context.WithTimeout(base, setupTimeout)
	s.mu.Lock()
	s.generation++
	gen := s.generation
	s.cancelSetup = cancel
	s.choose = make(chan string, 1)
	choose := s.choose
	s.setup = &Setup{Action: action, Node: node, State: SetupAuthorizing}
	s.mu.Unlock()
	if node != "" {
		return s.beginRemote(ctx, runCtx, cancel, gen, node)
	}

	authURL, err := s.oauth.Begin(runCtx, func(token string, err error) {
		if !s.current(gen) {
			if token != "" {
				s.revoke(token)
			}
			return
		}
		if err != nil {
			cancel()
			s.fail(gen, err)
			return
		}
		go func() {
			defer cancel()
			s.run(runCtx, gen, action, token, choose)
		}()
	})
	if err != nil {
		cancel()
		s.fail(gen, err)
		return Setup{}, apperr.Wrap(apperr.Upstream, err, "No se pudo iniciar la autorización en Cloudflare")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.generation == gen && s.setup != nil && s.setup.State == SetupAuthorizing {
		s.setup.AuthURL = authURL
	}
	s.notify()
	return Setup{Action: action, State: SetupAuthorizing, AuthURL: authURL}, nil
}

// CompleteSetup finishes the consent from a pasted return address.
func (s *Service) CompleteSetup(ctx context.Context, callbackURL string) error {
	if node := s.remoteNode(); node != "" {
		return s.completeRemote(ctx, node, callbackURL)
	}
	if err := s.oauth.CompleteURL(ctx, callbackURL); err != nil {
		// The cause is dropped from the message: it may echo the code.
		return apperr.Wrap(apperr.Invalid, err, "No se pudo completar la autorización: copia la dirección de retorno completa o empieza de nuevo")
	}
	return nil
}

// SelectAccount answers the account state.
func (s *Service) SelectAccount(ctx context.Context, id string) error {
	if node := s.remoteNode(); node != "" {
		return s.opts.Call(ctx, node, http.MethodPost, "/api/relay/setup/account", map[string]string{"account_id": id}, nil)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.setup == nil || s.setup.State != SetupAccount {
		return apperr.New(apperr.Conflict, "No hay ninguna elección de cuenta pendiente")
	}
	if !slices.ContainsFunc(s.setup.Accounts, func(a Account) bool { return a.ID == id }) {
		return apperr.New(apperr.Invalid, "Elige una de las cuentas de la lista")
	}
	s.setup.State = SetupDeploying
	s.choose <- id
	return nil
}

// CancelSetup abandons the operation and forgets it.
func (s *Service) CancelSetup() {
	s.stopSetup()
	s.mu.Lock()
	s.setup = nil
	s.mu.Unlock()
	s.notify()
}

func (s *Service) stopSetup() {
	node := s.remoteNode()
	s.mu.Lock()
	s.generation++
	cancel := s.cancelSetup
	s.cancelSetup = nil
	s.mu.Unlock()
	s.oauth.Cancel()
	if cancel != nil {
		cancel()
	}
	if node != "" {
		s.cancelRemote(node)
	}
}

func (s *Service) current(gen int) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.generation == gen
}

func (s *Service) update(gen int, change func(*Setup)) {
	s.mu.Lock()
	if s.generation != gen || s.setup == nil {
		s.mu.Unlock()
		return
	}
	change(s.setup)
	s.mu.Unlock()
	s.notify()
}

func (s *Service) fail(gen int, err error) {
	log.Printf("relay: setup: %v", err)
	s.update(gen, func(setup *Setup) {
		setup.State, setup.Error, setup.AuthURL = SetupFailed, setupMessage(err), ""
	})
}

func setupMessage(err error) string {
	switch {
	case errors.Is(err, cloudflare.ErrDenied):
		return "Has rechazado la autorización en Cloudflare. Vuelve a intentarlo y acepta el permiso"
	case errors.Is(err, cloudflare.ErrNotOwned):
		return "Ya existe un Worker con ese nombre que Dory no creó. Vuelve a intentarlo para usar otro nombre"
	case errors.Is(err, cloudflare.ErrNeedsOnboarding):
		return "Verifica tu correo y abre Workers en el panel de Cloudflare para terminar de configurar la cuenta; después reintenta"
	case errors.Is(err, cloudflare.ErrUnauthorized):
		return "Cloudflare rechazó la autorización. Reintenta con una cuenta que pueda administrar Workers"
	case errors.Is(err, context.DeadlineExceeded):
		return "La operación tardó demasiado. Reintenta"
	case errors.Is(err, context.Canceled):
		return "Operación cancelada"
	}
	if e := apperr.As(err); e != nil {
		return e.Message
	}
	return "No se pudo completar la operación en Cloudflare. Revisa la conexión y reintenta"
}

// revoke invalidates a Cloudflare token even if the operation was cancelled.
func (s *Service) revoke(token string) {
	ctx, cancel := context.WithTimeout(context.Background(), requestTimeout)
	defer cancel()
	if err := s.oauth.Revoke(ctx, token); err != nil {
		log.Printf("relay: revoke the Cloudflare token: %v", err)
	}
}

// run holds the Cloudflare token for one operation and always revokes it.
func (s *Service) run(ctx context.Context, gen int, action, token string, choose <-chan string) {
	err := func() error {
		defer s.revoke(token)
		s.update(gen, func(setup *Setup) { setup.State, setup.AuthURL = SetupDeploying, "" })
		cloud := s.cloud(token)
		if action == ActionDelete {
			return s.delete(ctx, gen, cloud)
		}
		return s.deploy(ctx, gen, action, cloud, choose)
	}()
	if err != nil {
		s.fail(gen, err)
		return
	}
	s.update(gen, func(setup *Setup) { setup.State, setup.Step, setup.Accounts = SetupDone, "", nil })
}

// attempt returns the persisted attempt, creating its script name.
func (s *Service) attempt(ctx context.Context) (attempt, error) {
	var a attempt
	raw, err := s.local.state(ctx, stateAttempt)
	if err != nil {
		return a, err
	}
	if raw != "" && json.Unmarshal([]byte(raw), &a) == nil && a.ScriptName != "" {
		return a, nil
	}
	a = attempt{ScriptName: scriptPrefix + randomHex(4)}
	return a, s.saveAttempt(ctx, a)
}

func (s *Service) saveAttempt(ctx context.Context, a attempt) error {
	raw, err := json.Marshal(a)
	if err != nil {
		return err
	}
	return s.local.setState(ctx, stateAttempt, string(raw))
}

var deploySteps = map[string]string{
	"check":     "Comprobando la cuenta",
	"upload":    "Subiendo el relay",
	"subdomain": "Preparando el subdominio workers.dev",
	"publish":   "Publicando el relay",
}

// pickAccount reuses the known account, takes the only one or asks the user.
func (s *Service) pickAccount(ctx context.Context, gen int, action string, cloud cloudAPI, preferred string, choose <-chan string) (Account, error) {
	accounts, err := cloud.Accounts(ctx)
	if err != nil {
		return Account{}, err
	}
	list := make([]Account, len(accounts))
	for i, a := range accounts {
		list[i] = Account{ID: a.ID, Name: a.Name}
	}
	if i := slices.IndexFunc(list, func(a Account) bool { return a.ID == preferred }); i >= 0 {
		return list[i], nil
	}
	switch {
	case action == ActionUpdate:
		return Account{}, apperr.New(apperr.Conflict, "La cuenta autorizada no es la del relay. Reintenta y elige la misma cuenta de Cloudflare")
	case len(list) == 0:
		return Account{}, apperr.New(apperr.Conflict, "La autorización no da acceso a ninguna cuenta de Cloudflare")
	case len(list) == 1:
		return list[0], nil
	}
	s.update(gen, func(setup *Setup) { setup.State, setup.Accounts = SetupAccount, list })
	select {
	case id := <-choose:
		i := slices.IndexFunc(list, func(a Account) bool { return a.ID == id })
		if i < 0 {
			return Account{}, context.Canceled
		}
		return list[i], nil
	case <-ctx.Done():
		return Account{}, ctx.Err()
	}
}

func (s *Service) deploy(ctx context.Context, gen int, action string, cloud cloudAPI, choose <-chan string) error {
	existing, err := s.relay(ctx)
	if err != nil {
		return err
	}
	var target attempt
	limits := DefaultLimits()
	if action == ActionUpdate {
		if existing == nil {
			return apperr.New(apperr.Conflict, "El relay se eliminó mientras tanto")
		}
		target = attempt{ScriptName: existing.ScriptName, AccountID: existing.AccountID}
		limits = limitsOf(*existing)
	} else if target, err = s.attempt(ctx); err != nil {
		return err
	}
	// The owner is part of the configuration, so it must be linked.
	if err := s.local.setState(ctx, stateDisconnected, ""); err != nil {
		return err
	}
	account, err := s.pickAccount(ctx, gen, action, cloud, target.AccountID, choose)
	if err != nil {
		return err
	}
	target.AccountID = account.ID
	if action == ActionCreate {
		if err := s.saveAttempt(ctx, target); err != nil {
			return err
		}
	}

	admin := newToken("dory_adm_")
	url, err := cloud.Deploy(ctx, account.ID, cloudflare.Script{
		Name: target.ScriptName, Module: worker.Source, CompatibilityDate: worker.CompatibilityDate,
		ClassName: worker.ClassName, AdminHash: hashHex(admin), Version: worker.Version, Tags: scriptTags(target.ScriptName),
	}, func(step string) {
		if text := deploySteps[step]; text != "" {
			s.update(gen, func(setup *Setup) { setup.Step = text })
		}
	})
	if err != nil {
		if action == ActionCreate && errors.Is(err, cloudflare.ErrNotOwned) {
			_ = s.local.setState(ctx, stateAttempt, "")
		}
		return err
	}
	if s.mode == modeSimulated {
		// The simulator serves each script under its own path, not workers.dev.
		url = s.sim + "/workers/" + target.ScriptName
	}
	if !s.allowed(url) {
		return apperr.New(apperr.Upstream, "Cloudflare devolvió una dirección de relay no válida")
	}

	// From here the deployed Worker only accepts the new credential.
	if err := s.local.putCredential(ctx, credAdmin, adminCredential{Token: admin, URL: url}); err != nil {
		return err
	}

	s.update(gen, func(setup *Setup) { setup.Step = "Esperando a que el relay responda" })
	if err := s.waitReady(ctx, client{http: s.http, url: url, token: admin}); err != nil {
		return err
	}
	s.update(gen, func(setup *Setup) { setup.Step = "Guardando la configuración" })
	rawLimits, err := json.Marshal(limits)
	if err != nil {
		return err
	}
	relay := data.Relay{ID: data.RelayID, URL: url, ScriptName: target.ScriptName, AccountID: account.ID,
		AccountName: account.Name, OwnerNode: s.opts.Node, WorkerVersion: worker.Version, Limits: rawLimits}
	// The owner is part of the configuration: a new consent lifts its
	// revocation.
	if row, err := s.nodeRow(ctx, s.opts.Node); err != nil {
		return err
	} else if row != nil && row.ArchivedAt == nil && row.RevokedAt != nil {
		if _, err := s.opts.Store.RelayNodes().Patch(ctx, s.opts.Node, data.Fields{"revoked_at": nil}); err != nil {
			return err
		}
	}
	if err := s.linkSelf(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	s.pushed = ""
	s.mu.Unlock()
	if err := s.push(ctx, relay); err != nil {
		return err
	}
	if _, err := s.opts.Store.Relays().Upsert(ctx, relay); err != nil {
		return err
	}
	if err := s.local.setState(ctx, stateAttempt, ""); err != nil {
		return err
	}
	s.Changed("relay")
	return nil
}

// waitReady retries until the new deployment answers and accepts its credential.
// An update that keeps the version finds the previous one healthy meanwhile.
func (s *Service) waitReady(ctx context.Context, c client) error {
	ctx, cancel := context.WithTimeout(ctx, healthTimeout)
	defer cancel()
	for delay := healthDelay; ; delay = min(delay*2, 10*time.Second) {
		if c.healthy(ctx, worker.Version) == nil && c.json(ctx, http.MethodGet, "/admin/status", nil, nil) == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return apperr.Wrap(apperr.Upstream, ctx.Err(), "El relay se desplegó pero todavía no responde. Reintenta en unos minutos")
		case <-time.After(delay):
		}
	}
}

// delete removes the Worker Dory created and archives its entities.
func (s *Service) delete(ctx context.Context, gen int, cloud cloudAPI) error {
	r, err := s.configured(ctx)
	if err != nil {
		return err
	}
	s.update(gen, func(setup *Setup) { setup.Step = "Eliminando el relay" })
	if err := cloud.Delete(ctx, r.AccountID, r.ScriptName, scriptTags(r.ScriptName)); err != nil {
		return err
	}
	s.write.Lock()
	defer s.write.Unlock()
	hooks, err := s.opts.Store.RelayWebhooks().ListAll(ctx, data.Filter{})
	if err != nil {
		return err
	}
	for _, h := range hooks {
		if err := s.opts.Store.RelayWebhooks().Archive(ctx, h.ID); err != nil {
			return err
		}
	}
	nodes, err := s.opts.Store.RelayNodes().ListAll(ctx, data.Filter{})
	if err != nil {
		return err
	}
	for _, n := range nodes {
		if err := s.opts.Store.RelayNodes().Archive(ctx, n.NodeID); err != nil {
			return err
		}
	}
	// The relay goes last: a partial failure leaves it there to retry.
	if err := s.opts.Store.Relays().Archive(ctx, data.RelayID); err != nil {
		return err
	}
	for _, name := range []string{credAdmin, credNode} {
		if err := s.local.deleteCredential(ctx, name); err != nil {
			return err
		}
	}
	if err := s.local.setState(ctx, stateAttempt, ""); err != nil {
		return err
	}
	s.mu.Lock()
	s.status, s.pushed, s.synced, s.lastError, s.syncError, s.lastContact = nil, "", map[string]string{}, "", "", time.Time{}
	s.mu.Unlock()
	s.Changed("relay")
	return nil
}
