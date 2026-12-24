//go:build linux

package devnode

import (
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"time"

	"github.com/migueel15/dory/internal/oplog"
)

const (
	demoProjectHuertoID  = "d0e00000-0000-4000-8000-000000000001"
	demoProjectRecetasID = "d0e00000-0000-4000-8000-000000000002"
	demoRepositoryID     = "https://github.com/ejemplo-inventado/huerto-urbano.git"

	demoThreadLongID     = "d0e00000-0000-4000-8000-000000000101"
	demoThreadToolsID    = "d0e00000-0000-4000-8000-000000000102"
	demoThreadErrorID    = "d0e00000-0000-4000-8000-000000000103"
	demoThreadLongTextID = "d0e00000-0000-4000-8000-000000000104"
	demoThreadImageID    = "d0e00000-0000-4000-8000-000000000105"
	demoThreadChatID     = "d0e00000-0000-4000-8000-000000000106"

	demoPlanAcceptedID    = "d0e00000-0000-4000-8000-000000000201"
	demoPlanPendingID     = "d0e00000-0000-4000-8000-000000000202"
	demoArtifactID        = "d0e00000-0000-4000-8000-000000000301"
	demoImageAttachmentID = "adj-demo-maceta"
)

type demoMessage struct {
	id, runID, role, text, title, detail, status string
	tool                                         any
	at                                           time.Time
}

type demoThread struct {
	id, projectID, taskID, mode, kind, title, branch string
	status, failure                                  string
	at                                               time.Time
	messages                                         []demoMessage
}

func writeDemoPNG(path string) error {
	img := image.NewRGBA(image.Rect(0, 0, 48, 48))
	for y := 0; y < 48; y++ {
		for x := 0; x < 48; x++ {
			g := uint8(120 + (x+y)*2)
			img.SetRGBA(x, y, color.RGBA{R: 70, G: g, B: 90, A: 255})
		}
	}
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	err = png.Encode(f, img)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	return err
}

func seedDemo(ctx context.Context, log *oplog.Log, stageDir, dataDir string) (copyOutcome, error) {
	out := copyOutcome{Used: SeedDemo}
	now := time.Now().UTC()
	repoPath, err := ensureSampleRepo(ctx, dataDir)
	if err != nil {
		return out, err
	}
	scratch := func(id string) string {
		return filepath.Join(dataDir, "scratch", id)
	}
	attachmentsDir := filepath.Join(dataDir, "attachments", demoThreadImageID)
	attachmentName := "maceta.png"
	attachmentPath := filepath.Join(attachmentsDir, demoImageAttachmentID+"-"+attachmentName)
	stageAttachment := filepath.Join(stageDir, "attachments", demoThreadImageID, demoImageAttachmentID+"-"+attachmentName)
	if err := os.MkdirAll(filepath.Dir(stageAttachment), 0o700); err != nil {
		return out, err
	}
	if err := writeDemoPNG(stageAttachment); err != nil {
		return out, err
	}
	imageDetailRaw, err := json.Marshal([]map[string]any{{
		"id": demoImageAttachmentID, "name": attachmentName, "mime": "image/png", "path": attachmentPath,
	}})
	if err != nil {
		return out, err
	}
	imageDetail := string(imageDetailRaw)

	repoURL := demoRepositoryID
	repoID := oplog.RepositoryID(repoURL)
	projectFields := func(slug, name, description, at string) map[string]any {
		return map[string]any{
			"slug": slug, "name": name, "description": description, "icon": "", "color": "",
			"created_at": at, "updated_at": at,
		}
	}

	acceptedPlanBody := "# Plan de trasplantes\n\n## Objetivo\n\nRevisar el calendario de trasplantes de la huerta y dejar las fechas listas para la temporada.\n\n## Pasos\n\n1. Revisar los semilleros.\n2. Anotar las fechas de cada variedad.\n3. Preparar un recordatorio para el equipo.\n"
	pendingPlanBody := "# Plan del recetario semanal\n\n## Objetivo\n\nOrganizar las recetas de la semana con ingredientes de temporada.\n\n## Preguntas abiertas\n\n- ¿Cuántas comidas debe cubrir el menú?\n- ¿Preferimos recetas rápidas entre semana?\n"
	artifactBody := "# Guía de cuidados del huerto\n\n## Riego\n\nRegar temprano y revisar la humedad antes de añadir agua.\n\n## Sustrato\n\nAirear la tierra y renovar el acolchado a principio de mes.\n\n## Notas\n\nEsta guía es un ejemplo ficticio para probar el entorno.\n"

	thLong := demoThread{
		id: demoThreadLongID, projectID: demoProjectHuertoID, taskID: "d0e00000-0000-4000-8000-000000000403",
		mode: "code", kind: "implement", title: "Riego por goteo: cálculo y montaje", branch: "feat/riego-goteo",
		status: "idle", at: now.Add(-2 * time.Hour),
	}
	thTools := demoThread{
		id: demoThreadToolsID, projectID: demoProjectHuertoID, taskID: "d0e00000-0000-4000-8000-000000000405",
		mode: "code", kind: "implement", title: "Corregir el riego de los tomates", branch: "feat/riego-tomates",
		status: "idle", at: now.Add(-3 * time.Hour),
	}
	thError := demoThread{
		id: demoThreadErrorID, projectID: demoProjectHuertoID,
		mode: "code", kind: "implement", title: "Error al preparar el PDF de notas", branch: "",
		status: "error", failure: "No se encontró el programa de conversión en esta máquina.", at: now.Add(-70 * time.Minute),
	}
	thLongText := demoThread{
		id: demoThreadLongTextID, projectID: demoProjectRecetasID, taskID: "d0e00000-0000-4000-8000-000000000404",
		mode: "code", kind: "plan", title: "Plan de menú semanal con recetas de temporada y aprovechamiento de ingredientes", branch: "",
		status: "idle", at: now.Add(-4 * time.Hour),
	}
	thImage := demoThread{
		id: demoThreadImageID, projectID: demoProjectHuertoID,
		mode: "code", kind: "implement", title: "Revisar la maceta de albahaca", branch: "main",
		status: "idle", at: now.Add(-5 * time.Hour),
	}
	thChat := demoThread{
		id:   demoThreadChatID,
		mode: "chat", kind: "implement", title: "Ideas para pasar una tarde lluviosa", branch: "",
		status: "idle", at: now.Add(-6 * time.Hour),
	}

	longAnswer := "Claro. Para organizar el riego por goteo de la huerta podemos separar el cálculo del montaje.\n\n" +
		"## Cómo calcular los turnos\n\n" +
		"Conviene medir primero el caudal de cada línea y repartir el tiempo según la superficie de cada bancal.\n\n" +
		"| Bancal | Superficie | Caudal | Turno |\n" +
		"| --- | --- | --- | --- |\n" +
		"| Tomates | 4 m² | 2 l/min | 12 min |\n" +
		"| Lechugas | 2 m² | 1 l/min | 8 min |\n" +
		"| Aromáticas | 1 m² | 0,5 l/min | 6 min |\n\n" +
		"## Ejemplo en Go\n\n" +
		"```go\n" +
		"type Turno struct {\n" +
		"    Bancal string\n" +
		"    Minutos int\n" +
		"}\n\n" +
		"func duracion(caudal float64, litros float64) int {\n" +
		"    return int(litros / caudal * 60)\n" +
		"}\n" +
		"```\n\n" +
		"## Siguientes pasos\n\n" +
		"1. Anotar el caudal de cada línea.\n" +
		"2. Probar un turno corto y revisar la humedad.\n" +
		"3. Ajustar los minutos según la época del año.\n"
	thLong.messages = []demoMessage{
		{id: "demo-msg-largo-1", runID: "demo-run-largo-1", role: "user", text: "¿Cómo organizo los turnos de riego por goteo para los bancales?", at: thLong.at.Add(-4 * time.Minute)},
		{id: "demo-msg-largo-2", runID: "demo-run-largo-1", role: "assistant", text: longAnswer, at: thLong.at.Add(-2 * time.Minute)},
	}

	diffBody := "@@ -1,5 +1,6 @@\n func riegoDiario(superficie float64) int {\n-\tminutos := int(superficie * 2)\n+\tminutos := int(superficie * 3)\n+\tif minutos < 5 { minutos = 5 }\n \treturn minutos\n }"
	thTools.messages = []demoMessage{
		{id: "demo-msg-herramientas-1", runID: "demo-run-herramientas-1", role: "user", text: "Corrige el cálculo del riego de los tomates y pasa las pruebas.", at: thTools.at.Add(-8 * time.Minute)},
		{id: "demo-msg-herramientas-2", runID: "demo-run-herramientas-1", role: "reasoning", text: "**Revisar el cálculo**\n\nVoy a revisar la función que calcula los minutos y después ejecutaré las pruebas.", at: thTools.at.Add(-7 * time.Minute)},
		{id: "demo-msg-herramientas-3", runID: "demo-run-herramientas-1", role: "tool", title: "Ejecutar pruebas", detail: "go test ./riego/...", status: "completed", text: "ok  \tejemplo/riego\t0.012s", at: thTools.at.Add(-6 * time.Minute),
			tool: map[string]any{"kind": "command", "name": "Bash", "command": "go test ./riego/...", "exit_code": 0, "summary": "Ejecutar las pruebas de riego"}},
		{id: "demo-msg-herramientas-4", runID: "demo-run-herramientas-1", role: "tool", title: "Editar calculo.go", status: "completed", text: "Cambios guardados", at: thTools.at.Add(-5 * time.Minute),
			tool: map[string]any{"kind": "edit", "name": "Edit", "files": []any{map[string]any{"path": "riego/calculo.go", "change": "update", "added": 2, "removed": 1, "diff": diffBody}}}},
		{id: "demo-msg-herramientas-5", runID: "demo-run-herramientas-1", role: "changes", tool: map[string]any{"kind": "changes", "name": "changes", "files": []any{map[string]any{"path": "riego/calculo.go", "change": "update", "added": 2, "removed": 1, "diff": diffBody}}}, at: thTools.at.Add(-4 * time.Minute)},
		{id: "demo-msg-herramientas-6", runID: "demo-run-herramientas-1", role: "assistant", text: "He ajustado el cálculo para que los bancales pequeños rieguen al menos cinco minutos. Las pruebas pasan.", at: thTools.at.Add(-2 * time.Minute)},
	}

	thError.messages = []demoMessage{
		{id: "demo-msg-error-1", runID: "demo-run-error-1", role: "user", text: "Convierte las notas de poda en un PDF para compartirlo.", at: thError.at.Add(-3 * time.Minute)},
		{id: "demo-msg-error-2", runID: "demo-run-error-1", role: "system", status: "failed", title: "Error al preparar el PDF", text: "No se encontró el programa de conversión en esta máquina. Instálalo y vuelve a intentarlo.", at: thError.at.Add(-2 * time.Minute)},
	}

	longSpanish := "# Plan de menú semanal para días fríos y lluviosos\n\n" +
		"## Organización de las comidas principales de la semana\n\n" +
		"La idea es cocinar una base el domingo y reaprovecharla durante varios días sin repetir exactamente el mismo plato. Así se ahorra tiempo y se evita tirar comida.\n\n" +
		"## Primeras compras y despensa básica\n\n" +
		"- Legumbres secas y conservadas.\n- Verduras de hoja para caldos y salteados.\n- Cereales y pan para congelar por raciones.\n\n" +
		"## Preparaciones que aguantan bien en la nevera\n\n" +
		"Un guiso de verduras, una bandeja de verduras asadas y una salsa de tomate sencilla permiten montar muchas variaciones distintas a lo largo de la semana.\n\n" +
		"## Cómo aprovechar las sobras sin perder sabor\n\n" +
		"Cada preparación se puede convertir en otra cosa: el guiso en sopa con pasta, las verduras asadas en una ensalada templada y la salsa en una base para un plato de cuchara.\n\n" +
		"## Propuesta de menú para los siete días con alternativas sencillas\n\n" +
		"Lunes: guiso de verduras. Martes: sopa de la misma base con pasta pequeña. Miércoles: verduras asadas con cereales. Jueves: ensalada templada con legumbres. Viernes: salsa de tomate con patata. Sábado: tortilla de lo que quede en la nevera. Domingo: preparación de nuevas bases.\n"
	thLongText.messages = []demoMessage{
		{id: "demo-msg-largo-texto-1", runID: "demo-run-largo-texto-1", role: "user", text: "Revisa las recetas que tengo apuntadas y propón un menú semanal con aprovechamiento de ingredientes.", at: thLongText.at.Add(-5 * time.Minute)},
		{id: "demo-msg-largo-texto-2", runID: "demo-run-largo-texto-1", role: "assistant", text: longSpanish, at: thLongText.at.Add(-2 * time.Minute)},
	}

	thImage.messages = []demoMessage{
		{id: "demo-msg-imagen-1", runID: "demo-run-imagen-1", role: "user", text: "¿Qué le puede pasar a esta maceta? Adjunto una foto.", detail: imageDetail, at: thImage.at.Add(-4 * time.Minute)},
		{id: "demo-msg-imagen-2", runID: "demo-run-imagen-1", role: "assistant", text: "La imagen muestra hojas con tono amarillento en la parte inferior. Puede deberse a un exceso de riego o a falta de drenaje; conviene revisar los agujeros de la maceta y dejar secar la capa superior antes de volver a regar.", at: thImage.at.Add(-2 * time.Minute)},
	}

	thChat.messages = []demoMessage{
		{id: "demo-msg-chat-1", runID: "demo-run-chat-1", role: "user", text: "¿Qué podemos hacer en casa un día de lluvia?", at: thChat.at.Add(-12 * time.Minute)},
		{id: "demo-msg-chat-2", runID: "demo-run-chat-1", role: "assistant", text: "Podéis montar un torneo de juegos de mesa, cocinar algo entre todos o preparar un mural con fotos antiguas.", at: thChat.at.Add(-10 * time.Minute)},
		{id: "demo-msg-chat-3", runID: "demo-run-chat-2", role: "user", text: "Me gusta la idea del mural. ¿Cómo lo organizamos?", at: thChat.at.Add(-8 * time.Minute)},
		{id: "demo-msg-chat-4", runID: "demo-run-chat-2", role: "assistant", text: "Podéis agrupar las fotos por temas y años, reservar una pared o cartulina grande y escribir títulos breves para cada grupo.", at: thChat.at.Add(-6 * time.Minute)},
	}

	threads := []demoThread{thLong, thTools, thError, thLongText, thImage, thChat}
	for _, th := range threads {
		if err := os.MkdirAll(filepath.Join(stageDir, "scratch", th.id), 0o700); err != nil {
			return out, err
		}
	}

	err = log.Tx(ctx, func(tx *oplog.Tx) error {
		if _, err := registerSampleProject(ctx, tx, log.Node(), repoPath, demoTime(now, -20*24*time.Hour)); err != nil {
			return err
		}
		out.Projects++
		p1 := projectFields("huerto-urbano", "Huerto urbano", "Proyecto ficticio para organizar bancales, riego y tareas de la huerta.", demoTime(now, -18*24*time.Hour))
		if _, err := tx.Write("project", demoProjectHuertoID, p1); err != nil {
			return err
		}
		p2 := projectFields("cuaderno-recetas", "Cuaderno de recetas", "Proyecto ficticio con recetas y planes de cocina inventados.", demoTime(now, -16*24*time.Hour))
		if _, err := tx.Write("project", demoProjectRecetasID, p2); err != nil {
			return err
		}
		out.Projects += 2
		if _, err := tx.Write("repository", repoID, map[string]any{
			"project_id": demoProjectHuertoID, "remote_url": repoURL, "default_branch": "main",
			"created_at": demoTime(now, -18*24*time.Hour), "updated_at": demoTime(now, -18*24*time.Hour),
		}); err != nil {
			return err
		}

		t := func(project, repo, title, description, stage, branch, position string, pr int64, age time.Duration) map[string]any {
			at := demoTime(now, -age)
			fields := map[string]any{
				"source": "internal", "external_id": "", "project_id": project, "title": title,
				"description": description, "stage": stage, "branch": branch, "position": position,
				"created_at": at, "updated_at": at,
			}
			if repo != "" {
				fields["repository_id"] = repo
			}
			if pr != 0 {
				fields["pr_number"] = pr
			}
			return fields
		}
		taskIDs := []string{
			"d0e00000-0000-4000-8000-000000000401",
			"d0e00000-0000-4000-8000-000000000402",
			"d0e00000-0000-4000-8000-000000000403",
			"d0e00000-0000-4000-8000-000000000404",
			"d0e00000-0000-4000-8000-000000000405",
			"d0e00000-0000-4000-8000-000000000406",
			"d0e00000-0000-4000-8000-000000000407",
			"d0e00000-0000-4000-8000-000000000408",
		}
		tasks := []map[string]any{
			t(demoProjectHuertoID, "", "Preparar la bandeja de semilleros", "Dejar lista la bandeja y el sustrato para la próxima siembra.", "inbox", "", "a", 0, 9*24*time.Hour),
			t(demoProjectHuertoID, "", "Revisar el calendario de trasplantes", "Ajustar las fechas de trasplante de cada variedad.", "ready", "", "b", 0, 8*24*time.Hour),
			t(demoProjectHuertoID, repoID, "Añadir riego por goteo", "Colocar una línea de goteo para los bancales principales.", "ready", "feat/riego-goteo", "c", 0, 7*24*time.Hour),
			t(demoProjectRecetasID, "", "Diseñar el recetario semanal", "Preparar un menú de siete días con recetas de temporada.", "ready", "", "d", 0, 6*24*time.Hour),
			t(demoProjectHuertoID, repoID, "Corregir el riego de los tomates", "Ajustar la duración del riego en el bancal de tomates.", "ready", "feat/riego-tomates", "e", 0, 5*24*time.Hour),
			t(demoProjectHuertoID, repoID, "Actualizar las notas de poda", "Revisar y completar las notas de poda del cuaderno.", "ready", "feat/notas-poda", "f", 13, 4*24*time.Hour),
			t(demoProjectRecetasID, "", "Publicar el índice de recetas", "Ordenar el índice y comprobar que no falte ninguna receta.", "done", "", "g", 0, 3*24*time.Hour),
			t(demoProjectRecetasID, "", "Probar una aplicación de menús", "Explorar una idea descartada para planificar menús.", "cancelled", "", "h", 0, 2*24*time.Hour),
		}
		for i, fields := range tasks {
			if _, err := tx.Write("task", taskIDs[i], fields); err != nil {
				return err
			}
			out.Tasks++
		}

		if _, err := tx.Write("plan", demoPlanAcceptedID, map[string]any{
			"task_id": taskIDs[1], "version": int64(1), "sections": map[string]any{}, "open_questions": []any{},
			"author": "agent", "accepted_at": demoTime(now, -7*24*time.Hour), "body_md": acceptedPlanBody,
			"revision": int64(1), "created_at": demoTime(now, -8*24*time.Hour), "updated_at": demoTime(now, -7*24*time.Hour),
		}); err != nil {
			return err
		}
		if _, err := tx.Write("plan", demoPlanPendingID, map[string]any{
			"task_id": taskIDs[3], "version": int64(1), "sections": map[string]any{}, "open_questions": []any{},
			"author": "agent", "body_md": pendingPlanBody, "revision": int64(1),
			"created_at": demoTime(now, -6*24*time.Hour), "updated_at": demoTime(now, -6*24*time.Hour),
		}); err != nil {
			return err
		}

		memories := []struct {
			id, scope, scopeID, kind, title, content string
			labels                                   []any
			age                                      time.Duration
		}{
			{"d0e00000-0000-4000-8000-000000000501", "global", "", "decision", "Usar datos ficticios en las pruebas", "Las pruebas del entorno de desarrollo usan siempre contenido inventado y direcciones de ejemplo.", []any{"entorno", "pruebas"}, 10 * 24 * time.Hour},
			{"d0e00000-0000-4000-8000-000000000502", "project", demoProjectHuertoID, "lesson", "Regar temprano evita pérdidas", "En el proyecto ficticio de la huerta se acordó revisar el riego a primera hora.", []any{"riego", "huerto"}, 5 * 24 * time.Hour},
			{"d0e00000-0000-4000-8000-000000000503", "project", demoProjectRecetasID, "context", "Recetas de temporada", "El recetario ficticio prioriza ingredientes de temporada y preparaciones sencillas.", []any{"recetas", "temporada"}, 4 * 24 * time.Hour},
		}
		for _, m := range memories {
			at := demoTime(now, -m.age)
			if _, err := tx.Write("memory", m.id, map[string]any{
				"scope": m.scope, "scope_id": m.scopeID, "kind": m.kind, "title": m.title, "content": m.content,
				"labels": m.labels, "created_at": at, "updated_at": at,
			}); err != nil {
				return err
			}
		}

		if _, err := tx.Write("artifact", demoArtifactID, map[string]any{
			"kind": "document", "title": "Guía de cuidados del huerto", "project_id": demoProjectHuertoID,
			"body": artifactBody, "revision": int64(1), "author": "user", "metadata": map[string]any{},
			"created_at": demoTime(now, -12*24*time.Hour), "updated_at": demoTime(now, -11*24*time.Hour),
		}); err != nil {
			return err
		}

		for _, th := range threads {
			at := demoTime(now, th.at.Sub(now))
			fields := map[string]any{
				"node_id": log.Node(), "provider": "claude", "model": "sonnet", "effort": "high",
				"runtime_mode": "full-access", "mode": th.mode, "title": th.title, "kind": th.kind,
				"branch": th.branch, "read_at": at, "created_at": at, "updated_at": at,
			}
			if th.projectID != "" {
				fields["project_id"] = th.projectID
			}
			if th.taskID != "" {
				fields["task_id"] = th.taskID
				fields["task_linked_at"] = at
			}
			if _, err := tx.Write("thread", th.id, fields); err != nil {
				return err
			}
			out.Threads++
			if th.taskID != "" && th.id == demoThreadLongID {
				if _, err := tx.Write("thread_pull", th.id+"/"+repoID+"/11", map[string]any{
					"branch": "feat/riego-goteo", "linked_by": "manual", "created_at": at, "updated_at": at,
				}); err != nil {
					return err
				}
			}
			if th.taskID != "" && th.id == demoThreadToolsID {
				if _, err := tx.Write("thread_pull", th.id+"/"+repoID+"/12", map[string]any{
					"branch": "feat/riego-tomates", "linked_by": "manual", "created_at": at, "updated_at": at,
				}); err != nil {
					return err
				}
			}
			failure := ""
			if th.status == "error" {
				failure = th.failure
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO thread_state(thread_id, node_id, status, error, last_activity_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
				th.id, log.Node(), th.status, failure, at, at); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO thread_runtime(thread_id, worktree_path, base_branch) VALUES (?, ?, ?)`,
				th.id, scratch(th.id), ""); err != nil {
				return err
			}
			for _, m := range th.messages {
				toolJSON := ""
				if m.tool != nil {
					raw, err := json.Marshal(m.tool)
					if err != nil {
						return err
					}
					toolJSON = string(raw)
				}
				msgAt := demoTime(now, m.at.Sub(now))
				if _, err := tx.ExecContext(ctx, `INSERT INTO thread_messages(id, thread_id, run_id, role, text, title, detail, status, streaming, created_at, updated_at, tool)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
					m.id, th.id, m.runID, m.role, m.text, m.title, m.detail, m.status, msgAt, msgAt, toolJSON); err != nil {
					return err
				}
				out.Messages++
			}
		}

		pullRepo := "ejemplo-inventado/huerto-urbano"
		pullJSON := func(number int, title, state string, draft bool, headRef, ci string, ciPending int, labels []any, labelColors map[string]any, reviewers []any) string {
			labelsJSON := labels
			if labelsJSON == nil {
				labelsJSON = []any{}
			}
			reviewersJSON := reviewers
			if reviewersJSON == nil {
				reviewersJSON = []any{}
			}
			raw, _ := json.Marshal(map[string]any{
				"repo": "ejemplo-inventado/huerto-urbano", "project_id": demoProjectHuertoID,
				"number": number, "title": title, "author": "ejemplo-inventado",
				"url":   fmt.Sprintf("https://github.com/ejemplo-inventado/huerto-urbano/pull/%d", number),
				"state": state, "updated_at": demoTime(now, -2*time.Hour),
				"labels": labelsJSON, "issues": []any{}, "draft": draft,
				"head_ref": headRef, "base_ref": "main", "review_decision": "",
				"approvals": int64(0), "approved_by": []any{}, "changes_by": []any{},
				"required_approvals": int64(1), "review_requests": reviewersJSON,
				"ci": ci, "ci_passed": int64(0), "ci_failed": int64(0), "ci_pending": int64(ciPending),
				"mergeable": "MERGEABLE", "merge_state": "CLEAN", "additions": int64(0), "deletions": int64(0), "changed_files": int64(0),
				"created_at": demoTime(now, -2*time.Hour), "closed_at": "",
				"comments": int64(0), "assignees": []any{}, "milestone": "", "label_colors": labelColors,
			})
			return string(raw)
		}
		pullRows := []struct {
			ref, state, data, headRef, at string
			number                        int
			draft                         int
		}{
			{"#11", "draft", pullJSON(11, "Añadir riego por goteo", "open", true, "feat/riego-goteo", "", 0, []any{"riego"}, map[string]any{"riego": "2da44e"}, nil), "feat/riego-goteo", demoTime(now, -2*time.Hour), 11, 1},
			{"#12", "open", pullJSON(12, "Corregir el riego de los tomates", "open", false, "feat/riego-tomates", "PENDING", 1, []any{"riego", "revisión"}, map[string]any{"riego": "2da44e", "revisión": "bfdadc"}, []any{"revisor-ejemplo"}), "feat/riego-tomates", demoTime(now, -3*time.Hour), 12, 0},
			{"#13", "open", pullJSON(13, "Actualizar las notas de poda", "open", false, "feat/notas-poda", "", 0, nil, map[string]any{}, nil), "feat/notas-poda", demoTime(now, -4*time.Hour), 13, 0},
		}
		for _, p := range pullRows {
			if _, err := tx.ExecContext(ctx, `INSERT INTO task_pulls(repo, ref, number, state, draft, data, updated_at, head_ref)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, pullRepo, p.ref, p.number, p.state, p.draft, p.data, p.at, p.headRef); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return out, fmt.Errorf("datos ficticios: %w", err)
	}
	return out, nil
}
