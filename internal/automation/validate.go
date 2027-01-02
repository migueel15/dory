package automation

import (
	"context"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // Windows nodes have no zone database
	"unicode/utf8"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/domain/threadmode"
	"github.com/migueel15/dory/internal/signals"
	"github.com/migueel15/dory/internal/workspace"
)

const (
	maxInstructions = 8000
	maxShort        = 200
	maxActions      = 8
	maxList         = 30
	minEveryMinutes = 5
	restrictedMode  = "approval-required"
)

var (
	repoName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9._-]+$`)
	clock    = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)

	sourceTypes = map[string][]string{
		signals.SourceGitHub: {signals.CIFinished, signals.WorkflowFinished, signals.JobFinished, signals.CheckFinished,
			signals.StatusChanged, signals.Push, signals.PullOpened, signals.PullUpdated, signals.PullReady,
			signals.PullClosed, signals.PullMerged, signals.PullLabeled, signals.ReviewSubmitted, signals.CommentCreated,
			signals.IssueOpened, signals.IssueClosed, signals.IssueReopened, signals.IssueLabeled},
		signals.SourceWebhook:  {signals.WebhookReceived},
		signals.SourceSchedule: {signals.ScheduleDue},
	}
	results = []string{signals.Success, signals.Failure, signals.Cancelled, "approved", "changes_requested", "commented"}
)

func short(label string, values ...string) error {
	for _, v := range values {
		if utf8.RuneCountInString(v) > maxShort {
			return invalid(label + " es demasiado largo")
		}
	}
	return nil
}

func list(label string, values []string) error {
	if len(values) > maxList {
		return invalid("Demasiados valores en " + label)
	}
	return short(label, values...)
}

// prepare normalizes in into a, checking it. fresh means the trigger is new, so
// a one-time date must be in the future.
func (s *Service) prepare(ctx context.Context, actor Actor, a *Automation, in Input, fresh bool) error {
	trimmed(&in.Name)
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 100 || strings.ContainsAny(in.Name, "\r\n") {
		return invalid("Pon un nombre de una línea de entre 1 y 100 caracteres")
	}
	if actor.restricted() {
		if in.ThreadID != "" && in.ThreadID != actor.Thread {
			return apperr.New(apperr.Forbidden, "Un agente solo puede suscribir su propio hilo")
		}
		if in.NodeID != "" && in.NodeID != a.NodeID {
			return apperr.New(apperr.Forbidden, "Elegir el nodo evaluador requiere permisos completos")
		}
	}
	a.Name, a.ThreadID = in.Name, in.ThreadID
	nodes := s.Nodes(ctx)
	known := func(id string) bool { return slices.ContainsFunc(nodes, func(n Node) bool { return n.ID == id }) }
	a.NodeID = in.NodeID
	if a.NodeID == "" || a.NodeID == "local" {
		a.NodeID = s.Node
	}
	if a.ThreadID != "" {
		t, err := s.Store.Thread(ctx, a.ThreadID)
		if err != nil {
			return invalid("El hilo está archivado o no existe")
		}
		a.NodeID = t.NodeID
	}
	if !known(a.NodeID) {
		return invalid("La máquina elegida no existe")
	}
	if err := s.checkTrigger(ctx, &in.Trigger, fresh); err != nil {
		return err
	}
	a.Trigger = in.Trigger

	if len(in.Actions) == 0 || len(in.Actions) > maxActions {
		return invalid("Añade entre 1 y 8 acciones")
	}
	in.Actions = slices.Clone(in.Actions)
	previous := make(map[string]Action)
	for _, action := range a.Actions {
		if action.ID != "" {
			previous[action.ID] = action
		}
	}
	for i := range in.Actions {
		act := &in.Actions[i]
		old, found := previous[act.ID]
		if !found {
			act.ID = newID()
		} else {
			delete(previous, act.ID)
		}
		// Never let an API client supply a binding to an arbitrary thread.
		act.BoundThreadID, act.Deleted = "", false
		if actor.full && act.Kind != ActionNotify && strings.TrimSpace(act.Instructions) == "" {
			return invalid("Escribe las instrucciones para el agente")
		}
		if utf8.RuneCountInString(act.Instructions) > maxInstructions {
			return invalid("Las instrucciones admiten como máximo 8000 caracteres")
		}
		for _, r := range act.Results {
			if !slices.Contains(results, r) {
				return invalid("Resultado desconocido: " + r)
			}
		}
		if a.ThreadID != "" && act.Kind != ActionNotify && act.Kind != ActionThread {
			return invalid("Una suscripción solo puede avisar o continuar su propio hilo")
		}
		switch act.Kind {
		case ActionNotify:
			act.ThreadID, act.NewThread = "", nil
		case ActionThread:
			act.NewThread = nil
			if a.ThreadID != "" {
				if act.ThreadID != "" && act.ThreadID != a.ThreadID {
					return invalid("Una suscripción solo puede actuar sobre su propio hilo")
				}
				act.ThreadID = a.ThreadID
				continue
			}
			if actor.restricted() {
				if act.ThreadID != "" && act.ThreadID != actor.Thread {
					return apperr.New(apperr.Forbidden, "Un agente solo puede enviar mensajes a su propio hilo")
				}
				act.ThreadID = actor.Thread
			}
			if old.Deleted && old.ThreadID == act.ThreadID {
				act.Deleted = true
				continue
			}
			if _, err := s.Store.Thread(ctx, act.ThreadID); err != nil {
				return invalid("El hilo de destino está archivado o no existe")
			}
		case ActionNewThread:
			act.ThreadID = ""
			if act.NewThread == nil {
				return invalid("Indica cómo debe ser el hilo nuevo")
			}
			nt := *act.NewThread
			if err := short("Un campo del hilo nuevo", nt.Provider, nt.Model, nt.Effort, nt.Title); err != nil {
				return err
			}
			if err := list("las máquinas", nt.Nodes); err != nil {
				return err
			}
			for _, n := range nt.Nodes {
				if !known(n) {
					return invalid("Una de las máquinas elegidas no existe")
				}
			}
			if nt.ProjectID != "" {
				if _, err := s.Store.Projects().Get(ctx, nt.ProjectID); err != nil {
					return invalid("El proyecto elegido no existe")
				}
			}
			if nt.Worktree != nil && *nt.Worktree {
				if nt.ProjectID == "" || nt.Mode == "chat" {
					return invalid("Para usar un worktree elige un proyecto con Git en un hilo de código")
				}
				node := a.NodeID
				if len(nt.Nodes) > 0 {
					node = nt.Nodes[0]
				}
				if err := s.checkWorktree(ctx, node, nt.ProjectID); err != nil {
					return err
				}
			}
			if nt.GroupID != "" && (old.NewThread == nil || nt.GroupID != old.NewThread.GroupID) {
				groups, err := s.Threads.ManageGroups(ctx, s.Store, app.ThreadGroupAction{Action: "list"})
				if err != nil {
					return err
				}
				if !slices.ContainsFunc(groups, func(g app.ThreadGroup) bool { return g.ID == nt.GroupID && !g.Archived }) {
					return invalid("El grupo ya no está activo. Elige otro grupo o quita la asignación")
				}
			}
			if nt.Mode == "chat" {
				nt.Worktree = nil
			}
			if nt.Mode != "" {
				if _, err := threadmode.Parse(nt.Mode); err != nil {
					return invalid("Modo de hilo no válido")
				}
			}
			if nt.RuntimeMode != "" && nt.RuntimeMode != restrictedMode && nt.RuntimeMode != "full-access" {
				return invalid("Modo de permisos no válido")
			}
			if actor.restricted() {
				if nt.RuntimeMode == "full-access" {
					return apperr.New(apperr.Forbidden, "El hilo nuevo no puede tener más permisos que este")
				}
				nt.RuntimeMode = restrictedMode
			}
			if nt.ReuseThread && old.NewThread != nil && compatible(*old.NewThread, nt) {
				act.BoundThreadID = old.BoundThreadID
			}
			act.NewThread = &nt
		default:
			return invalid("Acción desconocida: " + act.Kind)
		}
	}
	a.Actions = in.Actions

	l := in.Limits
	if l.MaxRuns < 0 || l.MaxRuns > 10000 || l.CooldownSeconds < 0 || l.CooldownSeconds > 7*86400 ||
		l.GroupSeconds < 0 || l.GroupSeconds > 3600 || l.WaitHours < 0 || l.WaitHours > 720 {
		return invalid("Algún límite está fuera de rango")
	}
	if fresh && l.ExpiresAt != nil && !l.ExpiresAt.After(s.now()) {
		return invalid("La caducidad debe ser una fecha futura")
	}
	a.Limits = l
	return nil
}

func (s *Service) checkTrigger(ctx context.Context, t *Trigger, fresh bool) error {
	known, ok := sourceTypes[t.Source]
	if !ok {
		return invalid("Origen desconocido: usa github, webhook o schedule")
	}
	if len(t.Types) == 0 {
		if t.Source == signals.SourceGitHub {
			return invalid("Elige al menos un tipo de evento")
		}
		t.Types = known
	}
	for _, typ := range t.Types {
		if !slices.Contains(known, typ) {
			return invalid("Tipo de evento desconocido: " + typ)
		}
	}
	for _, check := range []error{
		short("Una condición", t.Branch, t.Workflow, t.SHA, t.Repo),
		list("los resultados", t.Results), list("las etiquetas", t.Labels), list("los autores", t.Actors),
	} {
		if check != nil {
			return check
		}
	}
	for _, r := range t.Results {
		if !slices.Contains(results, r) {
			return invalid("Resultado desconocido: " + r)
		}
	}
	if t.Number < 0 {
		return invalid("El número de PR no es válido")
	}
	if t.Watch && t.Source != signals.SourceGitHub {
		return invalid("Solo se pueden vigilar PRs de GitHub")
	}
	if t.Watch && t.Number <= 0 {
		return invalid("Para vigilar una PR indica su número")
	}
	if len(t.Filters) > maxList {
		return invalid("Demasiados filtros")
	}
	for _, f := range t.Filters {
		if f.Path == "" || !slices.Contains([]string{"eq", "neq", "contains", "exists", "gt", "lt"}, f.Op) {
			return invalid("Cada filtro necesita una ruta y un operador válido")
		}
		if err := short("Un filtro", f.Path, text(f.Value)); err != nil {
			return err
		}
	}
	if t.Source != signals.SourceSchedule {
		t.Schedule = nil
	}
	switch t.Source {
	case signals.SourceGitHub:
		t.Repo = strings.ToLower(strings.TrimSpace(t.Repo))
		if !repoName.MatchString(t.Repo) {
			return invalid("Indica el repositorio como owner/nombre")
		}
		if slices.Contains(t.Types, signals.CIFinished) && t.Number == 0 && t.Branch == "" {
			return invalid("Para esperar a la CI indica un número de PR o una rama")
		}
	case signals.SourceWebhook:
		if _, err := s.Store.RelayWebhooks().Get(ctx, t.WebhookID); err != nil {
			return invalid("Ese webhook no existe")
		}
	case signals.SourceSchedule:
		return checkSchedule(t.Schedule, s.now(), fresh)
	}
	return nil
}

func checkSchedule(sc *Schedule, now time.Time, fresh bool) error {
	forms := 0
	if sc != nil {
		for _, set := range []bool{sc.At != nil, sc.EveryMinutes != 0, sc.Daily != ""} {
			if set {
				forms++
			}
		}
	}
	if forms != 1 {
		return invalid("El horario necesita exactamente una forma: fecha, intervalo o hora diaria")
	}
	if sc.Timezone != "" {
		if _, err := time.LoadLocation(sc.Timezone); err != nil {
			return invalid("Zona horaria no válida")
		}
	}
	switch {
	case sc.At != nil:
		if fresh && !sc.At.After(now) {
			return invalid("La fecha del horario ya pasó")
		}
	case sc.Daily != "":
		if !clock.MatchString(sc.Daily) {
			return invalid("Indica la hora como HH:MM")
		}
	case sc.EveryMinutes < minEveryMinutes || sc.EveryMinutes > 525600:
		return invalid("El intervalo mínimo es de " + strconv.Itoa(minEveryMinutes) + " minutos")
	}
	for _, d := range sc.Weekdays {
		if d < 0 || d > 6 {
			return invalid("Los días de la semana van de 0 (domingo) a 6")
		}
	}
	if sc.Interval < 0 || sc.Interval > 365 {
		return invalid("El intervalo de repetición debe estar entre 1 y 365")
	}
	if sc.MonthDay < 0 || sc.MonthDay > 31 {
		return invalid("El día del mes debe estar entre 1 y 31")
	}
	return nil
}

// A change of title, group or node preference does not replace the conversation.
func compatible(old, next NewThread) bool {
	old.Title, old.GroupID, old.Nodes = next.Title, next.GroupID, next.Nodes
	return reflect.DeepEqual(old, next)
}

func (s *Service) checkWorktree(ctx context.Context, node, project string) error {
	if node == s.Node {
		_, path, err := app.RepositoryCheckout(ctx, s.Store, &project, "")
		if err != nil {
			return err
		}
		if path != "" && workspace.HasCommit(ctx, path) {
			return nil
		}
	} else {
		var branches workspace.Branches
		if err := s.Peers.Call(ctx, node, "GET", "/api/nodes/local/projects/"+url.PathEscape(project)+"/branches", nil, &branches); err != nil {
			return err
		}
		if branches.Current != "" || len(branches.Branches) > 0 {
			return nil
		}
	}
	return invalid("El proyecto necesita un repositorio Git con al menos un commit para crear un worktree")
}
