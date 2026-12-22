package mcp

import (
	"context"
	"fmt"
	"slices"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
)

type groupInput struct {
	app.GroupEdit
	UserAuthorized  bool            `json:"user_authorized,omitempty" jsonschema:"For archive_all or delete_all set true when the user requested this action and scope in chat. An explicit request already authorizes it. Do not ask again."`
	RemoveWorktrees bool            `json:"remove_worktrees,omitempty" jsonschema:"Only for delete_all when the user explicitly requested removing worktrees and local changes. Defaults to false."`
	GroupIDs        []string        `json:"group_ids,omitempty" jsonschema:"Apply one action to several groups in order instead of group_id, including archive, archive_all and delete_all"`
	Actions         []app.GroupEdit `json:"actions,omitempty" jsonschema:"For batch: ordered group edits, e.g. several create actions each with name, icon, color and thread_ids. For lifecycle batches use the same action on every group."`
}

const groupHelp = `Manage thread groups. list returns ordered groups, icons, colors, collapse state and member IDs. create accepts name, optional icon, color (#RRGGBB) and initial thread_ids; edit changes name, icon and/or color (#RRGGBB). When creating or organizing groups, pick a representative icon (any Phosphor icon in PascalCase as ph:<Name>, e.g. ph:Bug, ph:Rocket, ph:Database, ph:Wrench, ph:BookOpen, ph:PaintBrush; any emoji as emoji:<emoji>; a monogram as mono:<letters>; or auto for name initials) and a matching color. assign or remove accepts thread_id or thread_ids; assign moves members from other groups. Removing the last member deletes its group; new empty groups cannot be archived. Use batch with actions for atomic edits, e.g. {"action":"batch","actions":[{"action":"create","name":"A","icon":"ph:Bug","color":"#ef4444","thread_ids":["t1","t2"]},{"action":"create","name":"B","icon":"ph:Rocket"}]}. Use group_ids for the same action on several groups. pin/unpin persist group priority. Pinned groups come first (missing pinned means false). up/down/move order groups within the same pin state; reorder orders threads. ungroup (legacy delete) keeps all threads. archive skips running turns and keeps worktrees. archive_all and delete_all include all members and subagents and stop active turns. delete_all permanently purges conversations across nodes. A direct chat request authorizes the specified action and groups: set user_authorized=true immediately. If authorization is missing or unclear, ask in chat and wait for the reply, without opening a popup. Keep worktrees unless explicitly asked to remove them.`

func manageThreadGroups(ctx context.Context, s *Deps, in groupInput) (any, error) {
	if in.Action == "batch" {
		if len(in.Actions) == 0 || in.GroupIDs != nil || in.ThreadIDs != nil || in.GroupID != "" || in.ThreadID != "" {
			return nil, data.ErrInvalid.Msgf("Para batch indica las operaciones en actions")
		}
		switch in.Actions[0].Action {
		case "archive", "archive_all", "delete_all":
			// One authorization covers the same action across the selected groups.
			in.Action = in.Actions[0].Action
			for _, edit := range in.Actions {
				if edit.Action != in.Action || edit.ThreadIDs != nil || edit.ThreadID != "" || edit.TargetID != "" {
					return nil, data.ErrInvalid.Msgf("Usa una misma acción por lote de archivado o eliminación, sin seleccionar hilos")
				}
				in.GroupIDs = append(in.GroupIDs, edit.GroupID)
			}
			in.Actions = nil
		default:
			return s.Threads.EditGroups(ctx, s.Store, in.Actions)
		}
	}
	if in.RemoveWorktrees && in.Action != "delete_all" {
		return nil, data.ErrInvalid.Msgf("Solo delete_all permite eliminar worktrees")
	}
	if in.Actions != nil {
		return nil, data.ErrInvalid.Msgf("Usa action=batch con actions")
	}
	if in.Action == "list" {
		return s.Threads.ManageGroups(ctx, s.Store, in.ThreadGroupAction)
	}
	ids := []string{in.GroupID}
	if in.GroupIDs != nil {
		if in.GroupID != "" || len(in.GroupIDs) == 0 || in.Action == "create" || in.Action == "pair" || in.Action == "assign" {
			return nil, data.ErrInvalid.Msgf("Destino incompatible con group_ids")
		}
		ids = in.GroupIDs
	}
	edits := make([]app.GroupEdit, 0, len(ids))
	seen := map[string]bool{}
	for _, id := range ids {
		if seen[id] || (id == "" && in.Action != "create" && in.Action != "pair") {
			return nil, data.ErrInvalid.Msgf("Falta un grupo o está repetido")
		}
		seen[id] = true
		edit := in.GroupEdit
		edit.GroupID = id
		edits = append(edits, edit)
	}
	switch in.Action {
	case "archive", "archive_all", "delete_all":
		if in.ThreadIDs != nil || in.ThreadID != "" || in.TargetID != "" {
			return nil, data.ErrInvalid.Msgf("Esta acción afecta al grupo completo, sin selección de hilos")
		}
		if in.Action != "archive" && !in.UserAuthorized {
			return map[string]any{
				"needs_confirmation": true, "action": in.Action, "group_ids": ids,
				"next": "If the user already requested this in chat, retry with user_authorized=true. Otherwise ask in chat and wait. Do not open a popup.",
			}, nil
		}
		return groupLifecycle(ctx, s, edits, in.RemoveWorktrees)
	default:
		return s.Threads.EditGroups(ctx, s.Store, edits)
	}
}

func groupLifecycle(ctx context.Context, s *Deps, edits []app.GroupEdit, removeWorktrees bool) (any, error) {
	groups, err := s.Threads.ManageGroups(ctx, s.Store, app.ThreadGroupAction{Action: "list"})
	if err != nil {
		return nil, err
	}
	action := edits[0].Action
	var commands []app.GroupMenuAction
	var labels []string
	var members []string
	for _, edit := range edits {
		index := slices.IndexFunc(groups, func(g app.ThreadGroup) bool { return g.ID == edit.GroupID && !g.Archived })
		if index < 0 {
			return nil, data.ErrInvalid.Msgf("Grupo activo no encontrado: %s", edit.GroupID)
		}
		g := groups[index]
		if action != "delete_all" && len(g.Threads) == 0 {
			return nil, data.ErrInvalid.Msgf("No se puede archivar el grupo vacío «%s»", g.Name)
		}
		commands = append(commands, app.GroupMenuAction{ThreadGroupAction: edit.ThreadGroupAction, ConfirmedIDs: g.Threads, RemoveWorktrees: removeWorktrees})
		labels = append(labels, fmt.Sprintf("«%s» (%d)", g.Name, len(g.Threads)))
		members = append(members, g.Threads...)
	}
	run := func(ctx context.Context) ([]app.ThreadGroup, error) {
		var result []app.ThreadGroup
		for i, command := range commands {
			next, err := s.Threads.ApplyGroupMenu(ctx, s.Store, command)
			if err != nil {
				return nil, data.ErrInvalid.Msgf("Operación incompleta en %s. Grupos completados: %d de %d. %v", labels[i], i, len(commands), err)
			}
			result = next
		}
		return result, nil
	}
	if action == "archive" {
		return run(ctx)
	}
	id := caller(ctx)
	if id == "" || s.Runtime == nil {
		return nil, data.ErrInvalid.Msgf("Esta operación requiere un hilo de Dory para identificar el turno que la solicita")
	}
	thread, err := s.Store.ThreadIncludingArchived(ctx, id)
	if err != nil {
		return nil, err
	}
	root := id
	if thread.ParentID != nil {
		root = *thread.ParentID
	}
	if slices.Contains(members, root) {
		bg := context.WithoutCancel(ctx)
		s.Runtime.DeferAfterTurn(id, func() {
			if _, err := run(bg); err != nil {
				s.Runtime.Note(bg, id, err.Error())
			}
		})
		return map[string]any{"scheduled": true, "next": "End this turn. The confirmed action runs after the reply is saved."}, nil
	}
	return run(ctx)
}
