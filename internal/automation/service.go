package automation

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"github.com/migueel15/dory/internal/runtime"
	"github.com/migueel15/dory/internal/signals"
)

// Signals is what the service needs from internal/signals.
type Signals interface {
	InterestsChanged()
	Current(context.Context, signals.Interest) ([]signals.Event, error)
	Delivery(ctx context.Context, repo, webhookID string) string
}

type Threads interface {
	Create(context.Context, app.CreateThread) (data.Thread, error)
	AwaitPreparation(context.Context, string) error
	ManageGroups(context.Context, *data.Store, app.ThreadGroupAction) ([]app.ThreadGroup, error)
}

type Runtime interface {
	Providers(context.Context) []runtime.Status
	SendFrom(ctx context.Context, id, sender, text string, files ...runtime.Attachment) error
}

type Peers interface {
	SendMessage(context.Context, string, string, peerapi.SendMessageRequest) error
	Call(ctx context.Context, node, method, path string, in, out any) error
}

// Node is a machine of the mesh, this one included.
type Node struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Online bool   `json:"online"`
}

type Options struct {
	Store   *data.Store
	Node    string
	Signals Signals
	Threads Threads
	Runtime Runtime
	Peers   Peers
	Notices app.Notices
	Nodes   func(context.Context) []Node
	// GitHub says whether this node has a GitHub session.
	GitHub  func(context.Context) bool
	Changed func(id string)
	Now     func() time.Time
}

// Service keeps the rules and runs the ones this node evaluates.
type Service struct {
	Options

	wake chan struct{}
	// mu serializes event intake with the start of runs that may absorb them.
	mu       sync.Mutex
	inflight map[string]bool
	// background tracks the state checks started by an activation.
	background sync.WaitGroup
}

func New(o Options) *Service {
	if o.Now == nil {
		o.Now = time.Now
	}
	return &Service{Options: o, wake: make(chan struct{}, 1), inflight: map[string]bool{}}
}

// Actor identifies the caller independently of what it can do. The zero
// value is the user. An agent always keeps its thread for attribution.
type Actor struct {
	Agent  bool
	Thread string
	full   bool
}

// Agent resolves the authenticated thread on each request. Never pass a
// destination, a filter or a client-supplied thread id here.
func (s *Service) Agent(ctx context.Context, thread string) (Actor, error) {
	a := Actor{Agent: true, Thread: thread}
	if thread == "" {
		return a, apperr.New(apperr.Forbidden, "Se necesita una credencial de hilo")
	}
	t, err := s.Store.Thread(ctx, thread)
	if err != nil {
		return a, apperr.New(apperr.Forbidden, "Se necesita un hilo abierto")
	}
	a.full = s.fullAccess(ctx, t)
	return a, nil
}

// Only explicit full access counts. A side chat is also limited by its
// current host, whereas a subagent has its own inherited runtime mode.
func (s *Service) fullAccess(ctx context.Context, t data.Thread) bool {
	if t.RuntimeMode != "full-access" {
		return false
	}
	if t.SideOf == nil {
		return true
	}
	host, err := s.Store.Thread(ctx, *t.SideOf)
	return err == nil && host.RuntimeMode == "full-access"
}

func (a Actor) restricted() bool { return a.Agent && !a.full }

func (a Actor) RequireFullAccess() error {
	if a.restricted() {
		return apperr.New(apperr.Forbidden, "Esta operación requiere permisos completos")
	}
	return nil
}

var errNotFound = apperr.New(apperr.NotFound, "Esa automatización no existe")

func invalid(message string) error { return apperr.New(apperr.Invalid, message) }

func (s *Service) db() *sql.DB { return s.Store.LocalDB() }

func (s *Service) now() time.Time { return s.Now().UTC() }

func stamp(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

func parseTime(v *string) *time.Time {
	if v == nil {
		return nil
	}
	t, err := time.Parse(time.RFC3339Nano, *v)
	if err != nil {
		return nil
	}
	return &t
}

func fromData(d data.Automation) (Automation, error) {
	a := Automation{ID: d.ID, Name: d.Name, ThreadID: d.ThreadID, NodeID: d.NodeID, Status: d.Status,
		StatusReason: d.StatusReason, CreatedBy: d.CreatedBy, CreatedIn: d.CreatedIn, Runs: int(d.Runs),
		LastRunAt: parseTime(d.LastRunAt), ActivatedAt: parseTime(d.ActivatedAt)}
	if t := parseTime(&d.CreatedAt); t != nil {
		a.CreatedAt = *t
	}
	if t := parseTime(&d.UpdatedAt); t != nil {
		a.UpdatedAt = *t
	}
	err := errors.Join(json.Unmarshal(d.Trigger, &a.Trigger), json.Unmarshal(d.Actions, &a.Actions), json.Unmarshal(d.Limits, &a.Limits))
	return a, err
}

// get returns a rule that was not deleted.
func (s *Service) get(ctx context.Context, id string) (Automation, error) {
	d, err := s.Store.Automations().Get(ctx, id)
	if errors.Is(err, data.ErrNotFound) {
		return Automation{}, errNotFound
	}
	if err != nil {
		return Automation{}, err
	}
	return fromData(d)
}

func (s *Service) all(ctx context.Context) ([]Automation, error) {
	rows, err := s.Store.Automations().ListAll(ctx, data.Filter{})
	if err != nil {
		return nil, err
	}
	out := make([]Automation, 0, len(rows))
	for _, d := range rows {
		a, err := fromData(d)
		if err != nil {
			log.Printf("automation: read %s: %v", d.ID, err)
			continue
		}
		out = append(out, a)
	}
	slices.SortFunc(out, func(a, b Automation) int { return a.CreatedAt.Compare(b.CreatedAt) })
	return out, nil
}

// visible limits a restricted agent to the rules of its thread and the ones it created.
func (a Actor) visible(r Automation) bool {
	return !a.restricted() || (a.Thread != "" && (r.ThreadID == a.Thread || r.CreatedIn == a.Thread))
}

func (s *Service) Get(ctx context.Context, actor Actor, id string) (Automation, error) {
	a, err := s.get(ctx, id)
	if err == nil && !actor.visible(a) {
		return Automation{}, errNotFound
	}
	return a, err
}

// List returns the rules the actor may see; thread narrows it to its
// subscriptions.
func (s *Service) List(ctx context.Context, actor Actor, thread string) ([]View, error) {
	rules, err := s.all(ctx)
	if err != nil {
		return nil, err
	}
	nodes := s.Nodes(ctx)
	out := []View{}
	for _, a := range rules {
		if actor.visible(a) && (thread == "" || a.ThreadID == thread) {
			out = append(out, s.view(ctx, a, nodes))
		}
	}
	return out, nil
}

func (s *Service) View(ctx context.Context, a Automation) View {
	return s.view(ctx, a, s.Nodes(ctx))
}

func (s *Service) view(ctx context.Context, a Automation, nodes []Node) View {
	v := View{Automation: a, Delivery: "local"}
	known := false
	for _, n := range nodes {
		if n.ID == a.NodeID {
			v.NodeName, v.NodeOnline, known = n.Name, n.Online, true
		}
	}
	if a.ThreadID != "" {
		if t, err := s.Store.ThreadIncludingArchived(ctx, a.ThreadID); err == nil {
			v.ThreadTitle = t.Title
		}
	}
	external := a.Trigger.Source != signals.SourceSchedule
	if external {
		v.Delivery = "unavailable"
		if s.Signals != nil {
			v.Delivery = s.Signals.Delivery(ctx, a.Trigger.Repo, a.Trigger.WebhookID)
		}
	}
	if a.Status != StatusActive {
		return v
	}
	if a.Trigger.Schedule != nil {
		v.NextAt = nextAt(*a.Trigger.Schedule, anchor(a), s.lastDue(ctx, a.ID), s.now())
	}
	switch {
	case !known:
		v.Problem = "La máquina que evalúa esta regla ya no forma parte de la malla."
	case !v.NodeOnline:
		v.Problem = "La máquina que evalúa esta regla está desconectada; la regla espera."
	case a.Trigger.Source == signals.SourceWebhook:
		if _, err := s.Store.Relays().Get(ctx, data.RelayID); err != nil {
			v.Problem = "Los webhooks necesitan un relay personal y no hay ninguno conectado."
		} else if h, err := s.Store.RelayWebhooks().Get(ctx, a.Trigger.WebhookID); err != nil {
			v.Problem = "El webhook de esta regla ya no existe."
		} else if h.Enabled == 0 {
			v.Problem = "El webhook de esta regla está pausado."
		}
	case a.Trigger.Source == signals.SourceGitHub && a.NodeID == s.Node && s.GitHub != nil && !s.GitHub(ctx):
		v.Problem = "Esta máquina no tiene una sesión de GitHub."
	}
	if v.Problem == "" && external && v.Delivery == "unavailable" {
		v.Problem = "Ahora mismo no hay ninguna forma de recibir estos eventos."
	}
	return v
}

// Create validates and stores a new rule.
func (s *Service) Create(ctx context.Context, actor Actor, in Input) (Automation, error) {
	a := Automation{Status: StatusActive, CreatedBy: "user"}
	if actor.Agent {
		a.CreatedBy, a.CreatedIn = "agent", actor.Thread
	}
	if err := s.prepare(ctx, actor, &a, in, true); err != nil {
		return Automation{}, err
	}
	now := stamp(s.now())
	d, err := s.Store.Automations().Create(ctx, data.Automation{
		Name: a.Name, ThreadID: a.ThreadID, NodeID: a.NodeID, Status: StatusActive,
		Trigger: mustJSON(a.Trigger), Actions: mustJSON(a.Actions), Limits: mustJSON(a.Limits),
		CreatedBy: a.CreatedBy, CreatedIn: a.CreatedIn, ActivatedAt: &now,
	})
	if err != nil {
		return Automation{}, err
	}
	out, err := fromData(d)
	if err == nil {
		s.activated(ctx, out)
	}
	return out, err
}

// Update replaces the name, trigger, actions and limits of a rule.
func (s *Service) Update(ctx context.Context, actor Actor, id string, in Input) (Automation, error) {
	a, err := s.Get(ctx, actor, id)
	if err != nil {
		return a, err
	}
	if in.ThreadID != "" && in.ThreadID != a.ThreadID {
		return a, invalid("Una regla no puede cambiar de hilo; crea otra")
	}
	in.ThreadID = a.ThreadID
	if in.NodeID == "" {
		in.NodeID = a.NodeID
	}
	previous := a.Trigger
	if err := s.prepare(ctx, actor, &a, in, !reflect.DeepEqual(previous, in.Trigger)); err != nil {
		return a, err
	}
	fields := data.Fields{"name": a.Name, "node_id": a.NodeID,
		"trigger": mustJSON(a.Trigger), "actions": mustJSON(a.Actions), "limits": mustJSON(a.Limits)}
	rearm := !reflect.DeepEqual(previous, a.Trigger)
	if rearm {
		fields["activated_at"] = stamp(s.now())
	}
	d, err := s.Store.Automations().PatchIf(ctx, id, stamp(a.UpdatedAt), fields)
	if err != nil {
		return Automation{}, err
	}
	out, err := fromData(d)
	if err == nil {
		if rearm && out.NodeID == s.Node {
			_, _ = s.db().ExecContext(ctx, `DELETE FROM automation_schedules WHERE automation_id = ?`, id)
		}
		s.activated(ctx, out)
	}
	return out, err
}

func (s *Service) patch(ctx context.Context, id string, fields data.Fields) (Automation, error) {
	// Decode the JSON columns so the store compares and replicates values.
	for _, col := range []string{"trigger", "actions", "limits"} {
		if raw, ok := fields[col].(json.RawMessage); ok {
			var v any
			if err := json.Unmarshal(raw, &v); err != nil {
				return Automation{}, err
			}
			fields[col] = v
		}
	}
	d, err := s.Store.Automations().Patch(ctx, id, fields)
	if errors.Is(err, data.ErrNotFound) {
		return Automation{}, errNotFound
	}
	if err != nil {
		return Automation{}, err
	}
	return fromData(d)
}

func (s *Service) Delete(ctx context.Context, actor Actor, id string) error {
	if _, err := s.Get(ctx, actor, id); err != nil {
		return err
	}
	if err := s.Store.Automations().Archive(ctx, id); err != nil {
		return err
	}
	s.cancelRuns(ctx, id, "La regla se eliminó")
	s.Changes("automation")
	return nil
}

func (s *Service) Pause(ctx context.Context, actor Actor, id string) (Automation, error) {
	a, err := s.Get(ctx, actor, id)
	if err != nil || a.Status != StatusActive {
		return a, err
	}
	a, err = s.patch(ctx, id, data.Fields{"status": StatusPaused, "status_reason": ""})
	if err == nil {
		s.cancelRuns(ctx, id, "La regla está pausada")
		s.Changes("automation")
	}
	return a, err
}

func (s *Service) Resume(ctx context.Context, actor Actor, id string) (Automation, error) {
	a, err := s.Get(ctx, actor, id)
	if err != nil || a.Status == StatusActive {
		return a, err
	}
	if a.Limits.ExpiresAt != nil && !a.Limits.ExpiresAt.After(s.now()) {
		return a, invalid("La regla ha caducado; cambia su fecha de caducidad")
	}
	if a.Limits.MaxRuns > 0 && a.Runs >= a.Limits.MaxRuns {
		return a, invalid("La regla ya alcanzó su máximo de ejecuciones; súbelo")
	}
	if reason := s.missingResource(ctx, a); reason != "" {
		return a, invalid(reason)
	}
	if !slices.ContainsFunc(s.Nodes(ctx), func(node Node) bool { return node.ID == a.NodeID }) {
		return a, invalid("Elige una máquina evaluadora que forme parte de la malla")
	}
	if a.ThreadID != "" {
		if _, err := s.Store.Thread(ctx, a.ThreadID); err != nil {
			return a, invalid("El hilo de esta suscripción está archivado o no existe")
		}
	}
	a, err = s.patch(ctx, id, data.Fields{"status": StatusActive, "status_reason": "", "activated_at": stamp(s.now())})
	if err == nil {
		s.activated(ctx, a)
	}
	return a, err
}

// activated asks for the events a rule now waits for. A rule evaluated on
// another node gets this when the write replicates there.
func (s *Service) activated(ctx context.Context, a Automation) {
	s.Changes("automation")
	if a.NodeID != s.Node || a.Status != StatusActive || s.Signals == nil || a.Trigger.Source == signals.SourceSchedule {
		return
	}
	if !slices.Contains(a.Trigger.Types, signals.CIFinished) {
		return
	}
	// The checks may have ended between the push and the subscription.
	bg := context.WithoutCancel(ctx)
	s.background.Go(func() {
		ctx, cancel := context.WithTimeout(bg, time.Minute)
		defer cancel()
		events, err := s.Signals.Current(ctx, interest(a))
		if err != nil {
			log.Printf("automation: current state for %s: %v", a.ID, err)
			return
		}
		for _, e := range events {
			if e.Type == signals.CIFinished {
				if err := s.Handle(ctx, e); err != nil {
					log.Printf("automation: handle %s: %v", e.ID, err)
				}
			}
		}
	})
}

// Changes tells the service that rules or threads changed, here or in a peer.
func (s *Service) Changes(entity string) {
	switch entity {
	case "automation":
		if s.Signals != nil {
			s.Signals.InterestsChanged()
		}
	case "thread", "project", "relay_webhook":
	default:
		return
	}
	s.kick()
}

func (s *Service) kick() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func interest(a Automation) signals.Interest {
	return signals.Interest{Repo: a.Trigger.Repo, Types: a.Trigger.Types, Number: a.Trigger.Number,
		Branch: a.Trigger.Branch, WebhookID: a.Trigger.WebhookID, Since: anchor(a)}
}

// Interests is what the active rules of this node wait for from outside.
func (s *Service) Interests(ctx context.Context) ([]signals.Interest, error) {
	rules, err := s.all(ctx)
	if err != nil {
		return nil, err
	}
	out := []signals.Interest{}
	for _, a := range rules {
		if a.NodeID == s.Node && a.Status == StatusActive && a.Trigger.Source != signals.SourceSchedule {
			out = append(out, interest(a))
		}
	}
	return out, nil
}

// anchor is the moment a rule started waiting.
func anchor(a Automation) time.Time {
	if a.ActivatedAt != nil {
		return *a.ActivatedAt
	}
	return a.CreatedAt
}

func mustJSON(v any) json.RawMessage {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return raw
}

func trimmed(v *string) { *v = strings.TrimSpace(*v) }
