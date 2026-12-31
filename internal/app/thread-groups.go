package app

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/migueel15/dory/internal/data"
)

type ThreadGroup struct {
	Retired   bool     `json:"retired,omitempty"` // metadata only, hidden until an automation needs it
	Pinned    bool     `json:"pinned,omitempty"`
	Icon      string   `json:"icon,omitempty"`
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Threads   []string `json:"thread_ids"`
	Archived  bool     `json:"archived"`
	Color     string   `json:"color"`
	Collapsed *bool    `json:"collapsed,omitempty"`
}

// A newly created group has a non-nil empty slice. Mark a group that
// loses its last member for removal after the destination index is used.
func (g *ThreadGroup) detach(id string) {
	if !slices.Contains(g.Threads, id) {
		return
	}
	g.Threads = slices.DeleteFunc(g.Threads, func(member string) bool { return member == id })
	if len(g.Threads) == 0 {
		g.Threads = nil
	}
}

type ThreadGroupAction struct {
	Recover  bool   `json:"-"` // internal assignment by a saved automation
	Icon     string `json:"icon,omitempty" jsonschema:"Group icon for create, pair or edit: ph:Rocket, emoji:🚀, mono:AB, auto (name initials), list (default), folder, shuffle, hammer, chart, fire, code, bug, rocket, star, book, chat"`
	Color    string `json:"color,omitempty" jsonschema:"Hex #RRGGBB for color, edit, create or pair"`
	TargetID string `json:"target_id,omitempty" jsonschema:"Ungrouped target for pair, group whose position to take for move, member whose position to take for reorder, or optional member to insert before for assign"`
	Action   string `json:"action" jsonschema:"list, batch, create, edit, rename, color, pin, unpin, collapse, expand, assign, remove, up, down, move, pair, reorder, ungroup (alias delete), archive, archive_all or delete_all"`
	GroupID  string `json:"group_id,omitempty" jsonschema:"Group to act on unless using group_ids, list, batch, create or pair"`
	Name     string `json:"name,omitempty" jsonschema:"Required for create and rename, optional for edit"`
	ThreadID string `json:"thread_id,omitempty" jsonschema:"Root thread for assign, remove, reorder or pair"`
}

const defaultGroupColor = "#3b82f6"

const groupsKey = "threads.groups"

var groupsMu sync.Mutex

// ConfirmedIDs snapshots membership for the UI and MCP before bulk actions.
type GroupMenuAction struct {
	ThreadGroupAction
	ConfirmedIDs    []string `json:"confirmed_ids"`
	RemoveWorktrees bool     `json:"remove_worktrees"`
}

// ManageGroups serializes edits from HTTP and MCP on this node. One replicated
// setting keeps order and exclusive membership together.
func (s *Threads) ManageGroups(ctx context.Context, store *data.Store, in ThreadGroupAction) ([]ThreadGroup, error) {
	return s.ApplyGroupMenu(ctx, store, GroupMenuAction{ThreadGroupAction: in})
}

// GroupEdit can populate a new group or change several memberships at once.
type GroupEdit struct {
	ThreadGroupAction
	ThreadIDs []string `json:"thread_ids,omitempty" jsonschema:"Ordered root thread IDs for create, assign or remove instead of thread_id"`
}

// EditGroups stages metadata edits in memory and publishes one setting only
// after every edit succeeds. Thread lifecycle actions have separate effects.
func (s *Threads) EditGroups(ctx context.Context, store *data.Store, edits []GroupEdit) ([]ThreadGroup, error) {
	groupsMu.Lock()
	defer groupsMu.Unlock()
	groups, err := loadThreadGroups(ctx, store)
	if err != nil {
		return nil, err
	}
	for i, edit := range edits {
		switch edit.Action {
		case "archive", "archive_all", "delete_all", "list", "batch":
			return nil, data.ErrInvalid.Msgf("La acción %s requiere una petición separada", edit.Action)
		}
		groups, err = s.applyEdit(ctx, store, groups, edit)
		if err != nil {
			return nil, data.ErrInvalid.Msgf("Operación %d (%s): %v", i+1, edit.Action, err)
		}
	}
	return saveThreadGroups(ctx, store, groups)
}

func (s *Threads) applyEdit(ctx context.Context, store *data.Store, groups []ThreadGroup, edit GroupEdit) ([]ThreadGroup, error) {
	in := GroupMenuAction{ThreadGroupAction: edit.ThreadGroupAction}
	if edit.ThreadIDs == nil {
		return s.changeGroup(ctx, store, groups, in)
	}
	if in.ThreadID != "" || (in.Action != "create" && in.Action != "assign" && in.Action != "remove") {
		return nil, data.ErrInvalid.Msgf("Usa thread_ids solo para create, assign o remove, sin thread_id")
	}
	var err error
	if in.Action == "create" {
		groups, err = s.changeGroup(ctx, store, groups, in)
		if err != nil {
			return nil, err
		}
		in.Action, in.GroupID = "assign", groups[len(groups)-1].ID
	} else if len(edit.ThreadIDs) == 0 {
		return nil, data.ErrInvalid.Msgf("Faltan los hilos")
	}
	seen := map[string]bool{}
	for _, id := range edit.ThreadIDs {
		if id == "" || seen[id] || id == in.TargetID {
			return nil, data.ErrInvalid.Msgf("Hilo vacío, repetido o usado como destino: %s", id)
		}
		seen[id] = true
		in.ThreadID = id
		groups, err = s.changeGroup(ctx, store, groups, in)
		if err != nil {
			return nil, data.ErrInvalid.Msgf("Hilo %s: %v", id, err)
		}
	}
	return groups, nil
}

func (s *Threads) ApplyGroupMenu(ctx context.Context, store *data.Store, in GroupMenuAction) ([]ThreadGroup, error) {
	groupsMu.Lock()
	defer groupsMu.Unlock()
	groups, err := loadThreadGroups(ctx, store)
	if err != nil {
		return nil, err
	}
	if in.Recover && in.Action == "assign" {
		i := slices.IndexFunc(groups, func(g ThreadGroup) bool { return g.ID == in.GroupID })
		switch {
		case i < 0:
			// Only a recorded deletion permits recreation. A missing setting
			// may simply be behind the rule on another node.
			old, err := storedGroups(ctx, store)
			if err != nil {
				return nil, err
			}
			for _, g := range old {
				if g.Retired && g.ID == in.GroupID {
					g.Retired, g.Threads = false, []string{}
					groups = append(groups, g)
					break
				}
			}
		case groups[i].Archived:
			// Keep the archive separate. All rules still target the original ID.
			g := groups[i]
			groups[i].ID = data.NewThreadID()
			g.Archived, g.Threads = false, []string{}
			groups = append(groups, g)
		case slices.Contains(groups[i].Threads, in.ThreadID):
			return groups, nil
		}
	}
	if in.Action == "list" {
		return groups, nil
	}
	groups, err = s.changeGroup(ctx, store, groups, in)
	if err != nil {
		return nil, err
	}
	return saveThreadGroups(ctx, store, groups)
}

var groupIconPattern = regexp.MustCompile(`^(ph:[A-Z][A-Za-z0-9]{0,63}|(emoji|mono):[^[:cntrl:]]{1,32})$`)

func (s *Threads) changeGroup(ctx context.Context, store *data.Store, groups []ThreadGroup, in GroupMenuAction) ([]ThreadGroup, error) {
	switch in.Icon {
	case "", "auto", "list", "folder", "shuffle", "hammer", "chart", "fire", "code", "bug", "rocket", "star", "book", "chat":
	default:
		if !groupIconPattern.MatchString(in.Icon) || strings.TrimSpace(in.Icon) != in.Icon {
			return nil, data.ErrInvalid.Msgf("Icono de grupo desconocido")
		}
	}
	color := defaultGroupColor
	if in.Action == "color" || ((in.Action == "create" || in.Action == "pair" || in.Action == "edit") && in.Color != "") {
		if len(in.Color) != 7 || in.Color[0] != '#' {
			return nil, data.ErrInvalid.Msgf("El color debe tener formato #RRGGBB")
		}
		if _, err := hex.DecodeString(in.Color[1:]); err != nil {
			return nil, data.ErrInvalid.Msgf("El color debe tener formato #RRGGBB")
		}
		color = strings.ToLower(in.Color)
	}
	name := strings.TrimSpace(in.Name)
	if (in.Action == "create" || in.Action == "rename") && name == "" {
		return nil, data.ErrInvalid.Msgf("Falta el nombre del grupo")
	}
	visibility := in.Action == "collapse" || in.Action == "expand"
	i := slices.IndexFunc(groups, func(g ThreadGroup) bool { return g.ID == in.GroupID && (!g.Archived || visibility) })
	if in.Action != "create" && in.Action != "pair" && i < 0 {
		return nil, data.ErrNotFound
	}
	if in.Action == "archive" && in.ConfirmedIDs != nil && !slices.Equal(in.ConfirmedIDs, groups[i].Threads) {
		return nil, data.ErrInvalid.Msgf("El grupo ha cambiado. Revisa sus hilos antes de archivar")
	}
	if (in.Action == "archive" || in.Action == "archive_all") && len(groups[i].Threads) == 0 {
		return nil, data.ErrInvalid.Msgf("No se puede archivar un grupo vacío")
	}
	switch in.Action {
	case "create":
		groups = append(groups, ThreadGroup{ID: data.NewThreadID(), Color: color, Icon: in.Icon, Name: name, Threads: []string{}})
	case "color":
		groups[i].Color = color
	case "pin", "unpin":
		pinned := in.Action == "pin"
		if groups[i].Pinned == pinned {
			return groups, nil
		}
		groups[i].Pinned = pinned
		// Move to the boundary between pinned and ordinary active groups.
		step := 1
		if pinned {
			step = -1
		}
		for j := i + step; j >= 0 && j < len(groups); j += step {
			if groups[j].Archived {
				continue
			}
			if groups[j].Pinned == pinned {
				break
			}
			groups[i], groups[j] = groups[j], groups[i]
			i = j
		}
	case "collapse", "expand":
		collapsed := in.Action == "collapse"
		if current := groups[i].Collapsed; current != nil && *current == collapsed {
			return groups, nil
		}
		groups[i].Collapsed = &collapsed
	case "rename", "edit":
		if in.Action == "edit" {
			if name == "" && ((in.Color == "" && in.Icon == "") || in.Name != "") {
				return nil, data.ErrInvalid.Msgf("Indica un nombre, color o icono válido")
			}
			if in.Icon != "" {
				groups[i].Icon = in.Icon
			}
			if in.Color != "" {
				groups[i].Color = color
			}
		}
		if name != "" {
			groups[i].Name = name
		}
	case "delete", "ungroup":
		groups = slices.Delete(groups, i, i+1)
	case "assign", "pair":
		t, err := store.Thread(ctx, in.ThreadID)
		if err != nil {
			return nil, err
		}
		if t.ParentID != nil || t.ArchivedAt != nil {
			return nil, data.ErrInvalid.Msgf("Selecciona un hilo principal activo")
		}
		if in.Action == "pair" {
			if in.TargetID == "" || in.TargetID == t.ID {
				return nil, data.ErrInvalid
			}
			target, err := store.Thread(ctx, in.TargetID)
			if err != nil {
				return nil, err
			}
			if target.ParentID != nil || target.ArchivedAt != nil {
				return nil, data.ErrInvalid
			}
			for j, g := range groups {
				if !slices.Contains(g.Threads, target.ID) {
					continue
				}
				if !g.Archived {
					return nil, data.ErrInvalid.Msgf("El hilo de destino ya pertenece a un grupo")
				}
				groups[j].detach(target.ID)
			}
			i = len(groups)
			groups = append(groups, ThreadGroup{ID: data.NewThreadID(), Color: color, Icon: in.Icon, Name: "Nuevo grupo", Threads: []string{target.ID}})
		}
		for j := range groups {
			if j != i {
				groups[j].detach(t.ID)
			}
		}
		if !slices.Contains(groups[i].Threads, t.ID) {
			ids := groups[i].Threads
			at := len(ids)
			if in.Action == "assign" && in.TargetID != "" {
				at = slices.Index(ids, in.TargetID)
				if at < 0 {
					return nil, data.ErrNotFound
				}
			}
			groups[i].Threads = slices.Insert(ids, at, t.ID)
		}
	case "reorder":
		ids := groups[i].Threads
		from, to := slices.Index(ids, in.ThreadID), slices.Index(ids, in.TargetID)
		if from < 0 || to < 0 {
			return nil, data.ErrNotFound
		}
		ids = slices.Delete(ids, from, from+1)
		groups[i].Threads = slices.Insert(ids, to, in.ThreadID)
	case "remove":
		if !slices.Contains(groups[i].Threads, in.ThreadID) {
			return nil, data.ErrNotFound
		}
		groups[i].detach(in.ThreadID)
	case "move":
		target := slices.IndexFunc(groups, func(g ThreadGroup) bool { return g.ID == in.TargetID && !g.Archived })
		if target < 0 {
			return nil, data.ErrNotFound
		}
		if groups[target].Pinned != groups[i].Pinned {
			return nil, data.ErrInvalid.Msgf("Solo puedes mover grupos dentro de la misma sección de fijación")
		}
		if target == i {
			return groups, nil
		}
		step := 1
		if target < i {
			step = -1
		}
		// Rotate only active slots, keeping archived groups in place.
		for j := i + step; i != target; j += step {
			if groups[j].Archived {
				continue
			}
			groups[i], groups[j] = groups[j], groups[i]
			i = j
		}
	case "up", "down":
		step := 1
		if in.Action == "up" {
			step = -1
		}
		for j := i + step; j >= 0 && j < len(groups); j += step {
			if !groups[j].Archived && groups[j].Pinned == groups[i].Pinned {
				groups[i], groups[j] = groups[j], groups[i]
				break
			}
		}
	case "archive_all", "delete_all":
		// Never extend a confirmation to members added while the dialog was open.
		if in.ConfirmedIDs == nil || !slices.Equal(in.ConfirmedIDs, groups[i].Threads) {
			return nil, data.ErrInvalid.Msgf("El grupo ha cambiado. Revisa sus hilos y confirma de nuevo")
		}
		for _, id := range groups[i].Threads {
			// A retry after a partial deletion can include already purged IDs.
			if _, err := store.ThreadIncludingArchived(ctx, id); errors.Is(err, data.ErrNotFound) && in.Action == "delete_all" {
				continue
			} else if err != nil {
				return nil, err
			}
			if in.Action == "delete_all" {
				if err := s.Delete(ctx, id, !in.RemoveWorktrees); err != nil {
					return nil, data.ErrInvalid.Msgf("Eliminación incompleta. Se conserva el grupo. %s", err)
				}
				continue
			}
			result, err := s.ArchiveGroup(ctx, ArchiveGroupRequest{
				ThreadID: id, Scope: ArchiveScopeThread, AllowInterrupt: true, KeepWorktree: true,
			})
			if err != nil {
				return nil, err
			}
			if len(result.Failed) > 0 {
				return nil, data.ErrInvalid.Msgf("Archivado incompleto. Se conserva el grupo. %s", result.Failed[0].Error)
			}
		}
		if in.Action == "delete_all" {
			groups = slices.Delete(groups, i, i+1)
		} else {
			groups[i].Archived = true
		}
	case "archive":
		ids := []string{}
		for _, id := range groups[i].Threads {
			_, err := store.ThreadIncludingArchived(ctx, id)
			if err != nil {
				return nil, err
			}
			ids = append(ids, id)
		}
		result := s.ArchiveBatch(ctx, ids)
		if len(result.Failed) > 0 {
			return nil, data.ErrInvalid.Msgf("Archivado incompleto: %s", result.Failed[0].Error)
		}
		for _, skip := range result.Skipped {
			if skip.Reason == ArchiveSkipActive {
				return nil, data.ErrInvalid.Msgf("Archivado incompleto. Reintenta cuando terminen los turnos activos")
			}
		}
		groups[i].Archived = true
	default:
		return nil, data.ErrInvalid
	}
	return groups, nil
}

// Called with groupsMu held. Repair old empty archives and reconcile purges
// even when the group setting arrives after the deletion mark.
func storedGroups(ctx context.Context, store *data.Store) ([]ThreadGroup, error) {
	groups := []ThreadGroup{}
	st, err := store.Settings().Get(ctx, groupsKey)
	if err == nil {
		if err = json.Unmarshal([]byte(st.Value), &groups); err != nil {
			return nil, err
		}
	} else if !errors.Is(err, data.ErrNotFound) {
		return nil, err
	}
	return groups, nil
}

func loadThreadGroups(ctx context.Context, store *data.Store) ([]ThreadGroup, error) {
	groups, err := storedGroups(ctx, store)
	if err != nil {
		return nil, err
	}
	groups = slices.DeleteFunc(groups, func(g ThreadGroup) bool { return g.Retired })
	if len(groups) == 0 {
		return groups, nil
	}
	raw, err := json.Marshal(groups)
	if err != nil {
		return nil, err
	}
	purged, err := store.PurgedGroupMembers(ctx, string(raw))
	if err != nil {
		return nil, err
	}
	dirty := len(purged) > 0
	for i := range groups {
		g := &groups[i]
		if g.Color == "" {
			g.Color = defaultGroupColor
		}
		if !g.Archived && g.Threads == nil {
			g.Threads = []string{}
		}
		for _, id := range purged {
			g.detach(id)
		}
		dirty = dirty || (g.Archived && len(g.Threads) == 0)
	}
	if dirty {
		return saveThreadGroups(ctx, store, groups)
	}
	return groups, nil
}

func saveThreadGroups(ctx context.Context, store *data.Store, groups []ThreadGroup) ([]ThreadGroup, error) {
	groups = slices.DeleteFunc(groups, func(g ThreadGroup) bool {
		return g.Threads == nil || (g.Archived && len(g.Threads) == 0)
	})
	// Preserve only the appearance of deleted automation destinations, in
	// the same replicated setting as the deletion. Never retain members.
	old, err := storedGroups(ctx, store)
	if err != nil {
		return nil, err
	}
	saved := groups
	present := make(map[string]bool, len(groups))
	for _, g := range groups {
		present[g.ID] = true
	}
	var destinations []string
	loaded := false
	for _, g := range old {
		if present[g.ID] {
			continue
		}
		if !loaded {
			loaded = true
			destinations, err = store.AutomationGroups(ctx)
			if err != nil {
				return nil, err
			}
		}
		if slices.Contains(destinations, g.ID) {
			saved = append(saved, ThreadGroup{ID: g.ID, Name: g.Name, Icon: g.Icon, Color: g.Color, Retired: true})
		}
	}
	raw, err := json.Marshal(saved)
	if err != nil {
		return nil, err
	}
	_, err = store.Settings().Upsert(ctx, data.Setting{ID: groupsKey, Value: string(raw)})
	return groups, err
}
