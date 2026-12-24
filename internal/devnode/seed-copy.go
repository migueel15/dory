//go:build linux

package devnode

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/schema"
)

type copyOutcome struct {
	Used      string
	Projects  int64
	Tasks     int64
	Threads   int64
	Messages  int64
	ThreadIDs []string
}

func sqliteReadOnlyURI(path string) string {
	abs, err := filepath.Abs(path)
	if err != nil {
		abs = path
	}
	return (&url.URL{Scheme: "file", Path: abs}).String() + "?mode=ro"
}

// copySeedDatabase copies a sanitized selection from the source node into the
// fresh staging database. The caller holds the instance lock.
func copySeedDatabase(ctx context.Context, db *sql.DB, log *oplog.Log, sourceDir, stageDir, dataDir string, projects, threads int, errOut io.Writer) (out copyOutcome, err error) {
	db.SetMaxOpenConns(1)
	sourceDB := filepath.Join(sourceDir, "dory.db")
	uri := sqliteReadOnlyURI(sourceDB)
	attach := fmt.Sprintf("ATTACH DATABASE '%s' AS src", strings.ReplaceAll(uri, "'", "''"))
	if _, err = db.ExecContext(ctx, attach); err != nil {
		return out, fmt.Errorf("adjuntar origen: %w", err)
	}
	defer func() {
		if _, detachErr := db.ExecContext(context.Background(), "DETACH DATABASE src"); err == nil && detachErr != nil {
			err = detachErr
		}
	}()

	var destVersion, sourceVersion int64
	if err = db.QueryRowContext(ctx, `SELECT COALESCE(MAX(version_id), 0) FROM main.goose_db_version`).Scan(&destVersion); err != nil {
		return out, fmt.Errorf("versión de la base nueva: %w", err)
	}
	if err = db.QueryRowContext(ctx, `SELECT COALESCE(MAX(version_id), 0) FROM src.goose_db_version`).Scan(&sourceVersion); err != nil {
		return out, fmt.Errorf("versión del origen: %w", err)
	}
	if sourceVersion > destVersion {
		fmt.Fprintf(errOut, "aviso: el origen tiene la versión %d y la instancia la %d; se usan datos ficticios\n", sourceVersion, destVersion)
		demoOut, err := seedDemo(ctx, log, stageDir, dataDir)
		if err != nil {
			return out, err
		}
		return demoOut, nil
	}

	out.Used = SeedCopy
	threadIDs := map[string]bool{}
	var orderedThreadIDs []string
	var countProjects, countTasks, countThreads, countMessages int64

	repoPath, err := ensureSampleRepo(ctx, dataDir)
	if err != nil {
		return out, err
	}
	err = log.Tx(ctx, func(tx *oplog.Tx) error {
		copiedProjects := map[string]bool{}
		if _, err := copyEntity(ctx, tx, "project", nil, nil, func(id string, _ map[string]any) {
			copiedProjects[id] = true
			countProjects++
		}); err != nil {
			return err
		}

		copiedRepos := map[string]bool{}
		if _, err := copyEntity(ctx, tx, "repository", func(row map[string]any) bool {
			return inSetRequired(row["project_id"], copiedProjects)
		}, nil, func(id string, _ map[string]any) {
			copiedRepos[id] = true
		}); err != nil {
			return err
		}

		copiedTasks := map[string]bool{}
		if _, err := copyEntity(ctx, tx, "task", func(row map[string]any) bool {
			return inSetOptional(row["project_id"], copiedProjects) &&
				inSetOptional(row["repository_id"], copiedRepos)
		}, nil, func(id string, _ map[string]any) {
			copiedTasks[id] = true
			countTasks++
		}); err != nil {
			return err
		}

		if _, err := copyEntity(ctx, tx, "task_dependency", func(row map[string]any) bool {
			return inSetRequired(row["task_id"], copiedTasks) &&
				inSetRequired(row["depends_on_id"], copiedTasks)
		}, nil, nil); err != nil {
			return err
		}

		if _, err := copyEntity(ctx, tx, "plan", func(row map[string]any) bool {
			return inSetRequired(row["task_id"], copiedTasks)
		}, nil, nil); err != nil {
			return err
		}

		if _, err := copyEntity(ctx, tx, "memory", func(row map[string]any) bool {
			if scope, _ := asString(row["scope"]); scope == "project" {
				return inSetRequired(row["scope_id"], copiedProjects)
			}
			return true
		}, nil, nil); err != nil {
			return err
		}

		if _, err := copyEntity(ctx, tx, "skill", nil, nil, nil); err != nil {
			return err
		}

		if _, err := copyEntity(ctx, tx, "setting", func(row map[string]any) bool {
			id, _ := asString(row["id"])
			return id == "models.favorites"
		}, nil, nil); err != nil {
			return err
		}

		selectedThreads, err := selectThreadIDs(ctx, tx, projects, threads, copiedProjects, copiedTasks)
		if err != nil {
			return err
		}
		if _, err := copyEntity(ctx, tx, "thread", func(row map[string]any) bool {
			id, _ := asString(row["id"])
			return selectedThreads[id]
		}, func(fields, _ map[string]any) bool {
			fields["node_id"] = log.Node()
			if parent, ok := fields["parent_id"].(string); ok && !selectedThreads[parent] {
				delete(fields, "parent_id")
			} else if _, ok := fields["parent_id"]; ok && !isString(fields["parent_id"]) {
				delete(fields, "parent_id")
			}
			if origin, ok := fields["origin_id"].(string); ok && !selectedThreads[origin] {
				delete(fields, "origin_id")
			} else if _, ok := fields["origin_id"]; ok && !isString(fields["origin_id"]) {
				delete(fields, "origin_id")
			}
			return true
		}, func(id string, _ map[string]any) {
			threadIDs[id] = true
			orderedThreadIDs = append(orderedThreadIDs, id)
			countThreads++
		}); err != nil {
			return err
		}

		if _, err := copyEntity(ctx, tx, "thread_pull", func(row map[string]any) bool {
			return inSetRequired(row["thread_id"], threadIDs) &&
				inSetRequired(row["repository_id"], copiedRepos)
		}, nil, nil); err != nil {
			return err
		}

		copiedArtifacts := map[string]bool{}
		if _, err := copyEntity(ctx, tx, "artifact", func(row map[string]any) bool {
			return inSetOptional(row["project_id"], copiedProjects)
		}, nil, func(id string, _ map[string]any) {
			copiedArtifacts[id] = true
		}); err != nil {
			return err
		}

		if _, err := copyEntity(ctx, tx, "artifact_link", func(row map[string]any) bool {
			return inSetRequired(row["thread_id"], threadIDs) &&
				inSetRequired(row["artifact_id"], copiedArtifacts)
		}, nil, nil); err != nil {
			return err
		}

		if _, err := copyEntity(ctx, tx, "artifact_data", func(row map[string]any) bool {
			return inSetRequired(row["artifact_id"], copiedArtifacts)
		}, nil, nil); err != nil {
			return err
		}

		if _, err := registerSampleProject(ctx, tx, log.Node(), repoPath, time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
			return err
		}
		countProjects++

		messages, err := copyLocalState(ctx, tx, log.Node(), dataDir)
		if err != nil {
			return err
		}
		countMessages = messages
		return nil
	})
	if err != nil {
		return out, err
	}
	out.Projects = countProjects
	out.Tasks = countTasks
	out.Threads = countThreads
	out.Messages = countMessages
	out.ThreadIDs = orderedThreadIDs
	return out, nil
}

func isString(v any) bool {
	_, ok := v.(string)
	return ok
}

func asString(v any) (string, bool) {
	if v == nil {
		return "", false
	}
	s, ok := v.(string)
	return s, ok
}

func inSetRequired(v any, set map[string]bool) bool {
	id, ok := asString(v)
	return ok && set[id]
}

func inSetOptional(v any, set map[string]bool) bool {
	if v == nil {
		return true
	}
	id, ok := asString(v)
	return ok && set[id]
}

func quoteIdent(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

func tableColumns(ctx context.Context, tx *oplog.Tx, schemaName, table string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, fmt.Sprintf("PRAGMA %s.table_info('%s')", schemaName, strings.ReplaceAll(table, "'", "''")))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var cols []string
	for rows.Next() {
		var cid, notNull, pk int
		var name, typ string
		var dflt any
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			return nil, err
		}
		cols = append(cols, name)
	}
	return cols, rows.Err()
}

func stringSet(cols []string) map[string]bool {
	set := make(map[string]bool, len(cols))
	for _, col := range cols {
		set[col] = true
	}
	return set
}

func decodeJSONText(v any) (any, error) {
	text, ok := v.(string)
	if !ok {
		return v, nil
	}
	dec := json.NewDecoder(strings.NewReader(text))
	dec.UseNumber()
	var out any
	if err := dec.Decode(&out); err != nil {
		return nil, err
	}
	return out, nil
}

func keyString(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case int64:
		return strconv.FormatInt(x, 10)
	case float64:
		if x == float64(int64(x)) {
			return strconv.FormatInt(int64(x), 10)
		}
		return strconv.FormatFloat(x, 'f', -1, 64)
	case json.Number:
		return x.String()
	case []byte:
		return string(x)
	default:
		return fmt.Sprint(x)
	}
}

func copyEntity(ctx context.Context, tx *oplog.Tx, entity string, filter func(map[string]any) bool, transform func(map[string]any, map[string]any) bool, onRow func(string, map[string]any)) (int64, error) {
	spec, ok := schema.Lookup(entity)
	if !ok {
		return 0, fmt.Errorf("entidad desconocida: %s", entity)
	}
	srcCols, err := tableColumns(ctx, tx, "src", spec.Table)
	if err != nil {
		return 0, fmt.Errorf("columnas de %s: %w", spec.Table, err)
	}
	if len(srcCols) == 0 {
		return 0, nil
	}
	mainCols, err := tableColumns(ctx, tx, "main", spec.Table)
	if err != nil {
		return 0, fmt.Errorf("columnas destino de %s: %w", spec.Table, err)
	}
	srcSet := stringSet(srcCols)
	mainSet := stringSet(mainCols)
	for _, key := range spec.Key {
		if !srcSet[key] {
			return 0, nil
		}
	}

	var fieldCols []string
	for _, name := range spec.ColumnNames() {
		if srcSet[name] && mainSet[name] {
			fieldCols = append(fieldCols, name)
		}
	}
	var readCols []string
	seen := map[string]bool{}
	addRead := func(name string) {
		if name != "" && srcSet[name] && !seen[name] {
			seen[name] = true
			readCols = append(readCols, name)
		}
	}
	for _, key := range spec.Key {
		addRead(key)
	}
	for _, col := range fieldCols {
		addRead(col)
	}
	addRead("archived_at")

	quoted := make([]string, len(readCols))
	for i, col := range readCols {
		quoted[i] = quoteIdent(col)
	}
	rows, err := tx.QueryContext(ctx, fmt.Sprintf("SELECT %s FROM src.%s", strings.Join(quoted, ", "), quoteIdent(spec.Table)))
	if err != nil {
		return 0, fmt.Errorf("leer %s: %w", spec.Table, err)
	}
	defer rows.Close()

	var count int64
	for rows.Next() {
		vals := make([]any, len(readCols))
		ptrs := make([]any, len(vals))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return 0, err
		}
		row := make(map[string]any, len(readCols))
		for i, col := range readCols {
			v := vals[i]
			if b, ok := v.([]byte); ok {
				v = string(b)
			}
			row[col] = v
		}
		if archived, exists := row["archived_at"]; exists && archived != nil {
			continue
		}
		if filter != nil && !filter(row) {
			continue
		}
		parts := make([]string, len(spec.Key))
		for i, key := range spec.Key {
			v := row[key]
			if v == nil {
				return 0, fmt.Errorf("%s: clave nula en %s", entity, key)
			}
			parts[i] = keyString(v)
		}
		id := strings.Join(parts, "/")
		fields := make(map[string]any, len(fieldCols))
		for _, col := range fieldCols {
			v := row[col]
			if v == nil {
				continue
			}
			if spec.IsJSON(col) {
				decoded, err := decodeJSONText(v)
				if err != nil {
					return 0, fmt.Errorf("%s %s: JSON de %s: %w", entity, id, col, err)
				}
				v = decoded
			}
			fields[col] = v
		}
		if transform != nil && !transform(fields, row) {
			continue
		}
		if _, err := tx.Write(entity, id, fields); err != nil {
			return 0, err
		}
		count++
		if onRow != nil {
			onRow(id, row)
		}
	}
	return count, rows.Err()
}

type sourceThread struct {
	id        string
	projectID string
	taskID    string
	activity  time.Time
	status    string
}

func parseStoredTime(text string) time.Time {
	if text == "" {
		return time.Time{}
	}
	if t, err := time.Parse(time.RFC3339Nano, text); err == nil {
		return t
	}
	if t, err := time.Parse(time.RFC3339, text); err == nil {
		return t
	}
	return time.Time{}
}

func selectThreadIDs(ctx context.Context, tx *oplog.Tx, projects, threads int, copiedProjects, copiedTasks map[string]bool) (map[string]bool, error) {
	selected := map[string]bool{}
	projectActivity := map[string]time.Time{}
	pRows, err := tx.QueryContext(ctx, `SELECT id, COALESCE(updated_at, '') FROM src.projects WHERE archived_at IS NULL`)
	if err != nil {
		return nil, err
	}
	for pRows.Next() {
		var id, updated string
		if err := pRows.Scan(&id, &updated); err != nil {
			pRows.Close()
			return nil, err
		}
		projectActivity[id] = parseStoredTime(updated)
	}
	if err := pRows.Close(); err != nil {
		return nil, err
	}
	if err := pRows.Err(); err != nil {
		return nil, err
	}

	rows, err := tx.QueryContext(ctx, `SELECT t.id, t.project_id, t.task_id, COALESCE(t.updated_at, ''), COALESCE(t.created_at, ''), s.status, s.last_activity_at
		FROM src.threads t LEFT JOIN src.thread_state s ON s.thread_id = t.id
		WHERE t.archived_at IS NULL`)
	if err != nil {
		return nil, err
	}
	var candidates []sourceThread
	for rows.Next() {
		var id, updated, created string
		var projectID, taskID, status, lastActivity sql.NullString
		if err := rows.Scan(&id, &projectID, &taskID, &updated, &created, &status, &lastActivity); err != nil {
			rows.Close()
			return nil, err
		}
		activity := parseStoredTime(lastActivity.String)
		if activity.IsZero() {
			activity = parseStoredTime(updated)
		}
		if activity.IsZero() {
			activity = parseStoredTime(created)
		}
		th := sourceThread{id: id, projectID: projectID.String, taskID: taskID.String, activity: activity, status: status.String}
		candidates = append(candidates, th)
		if th.projectID != "" && !th.activity.IsZero() {
			if current, ok := projectActivity[th.projectID]; !ok || th.activity.After(current) {
				projectActivity[th.projectID] = th.activity
			}
		}
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	type projectRank struct {
		id string
		at time.Time
	}
	var ranked []projectRank
	for id := range copiedProjects {
		ranked = append(ranked, projectRank{id: id, at: projectActivity[id]})
	}
	sort.Slice(ranked, func(i, j int) bool {
		if !ranked[i].at.Equal(ranked[j].at) {
			return ranked[i].at.After(ranked[j].at)
		}
		return ranked[i].id < ranked[j].id
	})
	if projects > len(ranked) {
		projects = len(ranked)
	}
	chosenProjects := map[string]bool{}
	for _, item := range ranked[:projects] {
		chosenProjects[item.id] = true
	}

	groups := map[string][]sourceThread{"": nil}
	for id := range chosenProjects {
		groups[id] = nil
	}
	for _, th := range candidates {
		if th.status == "working" || th.status == "waiting" {
			continue
		}
		if th.taskID != "" && !copiedTasks[th.taskID] {
			continue
		}
		group := th.projectID
		if group != "" && !chosenProjects[group] {
			continue
		}
		groups[group] = append(groups[group], th)
	}
	for _, list := range groups {
		sort.Slice(list, func(i, j int) bool {
			if !list[i].activity.Equal(list[j].activity) {
				return list[i].activity.After(list[j].activity)
			}
			return list[i].id < list[j].id
		})
		if len(list) > threads {
			list = list[:threads]
		}
		for _, th := range list {
			selected[th.id] = true
		}
	}
	return selected, nil
}

func copyLocalTable(ctx context.Context, tx *oplog.Tx, table, where string, override map[string]string) (int64, error) {
	srcCols, err := tableColumns(ctx, tx, "src", table)
	if err != nil {
		return 0, err
	}
	if len(srcCols) == 0 {
		return 0, nil
	}
	mainCols, err := tableColumns(ctx, tx, "main", table)
	if err != nil {
		return 0, err
	}
	mainSet := stringSet(mainCols)
	var cols, exprs []string
	for _, col := range srcCols {
		if !mainSet[col] {
			continue
		}
		cols = append(cols, quoteIdent(col))
		if expr, ok := override[col]; ok {
			exprs = append(exprs, expr)
		} else {
			exprs = append(exprs, quoteIdent(col))
		}
	}
	if len(cols) == 0 {
		return 0, nil
	}
	query := fmt.Sprintf("INSERT INTO main.%s (%s) SELECT %s FROM src.%s",
		quoteIdent(table), strings.Join(cols, ", "), strings.Join(exprs, ", "), quoteIdent(table))
	if where != "" {
		query += " WHERE " + where
	}
	res, err := tx.ExecContext(ctx, query)
	if err != nil {
		return 0, fmt.Errorf("copiar %s: %w", table, err)
	}
	return res.RowsAffected()
}

func copyLocalState(ctx context.Context, tx *oplog.Tx, nodeID, dataDir string) (int64, error) {
	messages, err := copyLocalTable(ctx, tx, "thread_messages", "thread_id IN (SELECT id FROM main.threads)", map[string]string{"streaming": "0"})
	if err != nil {
		return 0, err
	}
	if _, err := copyLocalTable(ctx, tx, "thread_events", "thread_id IN (SELECT id FROM main.threads)", nil); err != nil {
		return 0, err
	}
	if _, err := copyLocalTable(ctx, tx, "usage_turns", "thread_id IN (SELECT id FROM main.threads)", nil); err != nil {
		return 0, err
	}
	if _, err := copyLocalTable(ctx, tx, "usage_steps", "run_id IN (SELECT run_id FROM main.usage_turns)", nil); err != nil {
		return 0, err
	}
	if _, err := copyLocalTable(ctx, tx, "usage_parts", "run_id IN (SELECT run_id FROM main.usage_turns)", nil); err != nil {
		return 0, err
	}
	for _, table := range []string{"task_pulls", "external_tasks_cache", "pr_file_reviews"} {
		if _, err := copyLocalTable(ctx, tx, table, "", nil); err != nil {
			return 0, err
		}
	}
	if _, err := copyLocalTable(ctx, tx, "artifact_versions", "artifact_id IN (SELECT id FROM main.artifacts)", nil); err != nil {
		return 0, err
	}

	scratchPrefix := filepath.Join(dataDir, "scratch") + string(filepath.Separator)
	if _, err := tx.ExecContext(ctx, `INSERT INTO main.thread_runtime(thread_id, worktree_path, base_branch, session_id, session_provider, workspace_root, last_turn_model)
		SELECT t.id, ? || t.id, '', '', '', '', COALESCE(r.last_turn_model, '{}')
		FROM main.threads t LEFT JOIN src.thread_runtime r ON r.thread_id = t.id`, scratchPrefix); err != nil {
		return 0, fmt.Errorf("copiar thread_runtime: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO main.thread_state(thread_id, node_id, status, error, last_activity_at, updated_at)
		SELECT t.id, ?,
			CASE WHEN s.status = 'error' THEN 'error' ELSE 'idle' END,
			CASE WHEN s.status = 'error' THEN COALESCE(s.error, '') ELSE '' END,
			s.last_activity_at, COALESCE(s.updated_at, t.updated_at)
		FROM main.threads t LEFT JOIN src.thread_state s ON s.thread_id = t.id`, nodeID); err != nil {
		return 0, fmt.Errorf("copiar thread_state: %w", err)
	}
	return messages, nil
}

func copySeedFiles(sourceDir, stageDir string, threadIDs []string) error {
	// Only these data folders are copied; scratch is recreated empty per thread.
	if err := copyTree(filepath.Join(sourceDir, "attachments", "tasks"), filepath.Join(stageDir, "attachments", "tasks")); err != nil {
		return err
	}
	for _, id := range threadIDs {
		if id == "" || id == "." || id == ".." || strings.ContainsAny(id, `/\`) {
			return fmt.Errorf("id de hilo inválido para adjuntos: %q", id)
		}
		if err := copyTree(filepath.Join(sourceDir, "attachments", id), filepath.Join(stageDir, "attachments", id)); err != nil {
			return err
		}
		if err := os.MkdirAll(filepath.Join(stageDir, "scratch", id), 0o700); err != nil {
			return err
		}
	}
	if err := copyTree(filepath.Join(sourceDir, "blobs"), filepath.Join(stageDir, "blobs")); err != nil {
		return err
	}
	return copyTree(filepath.Join(sourceDir, "whiteboard-previews"), filepath.Join(stageDir, "whiteboard-previews"))
}

func copyTree(src, dst string) error {
	info, err := os.Lstat(src)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil
	}
	if !info.IsDir() {
		return fmt.Errorf("no es una carpeta: %s", src)
	}
	if err := os.MkdirAll(dst, 0o700); err != nil {
		return err
	}
	entries, err := os.ReadDir(src)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		from := filepath.Join(src, entry.Name())
		to := filepath.Join(dst, entry.Name())
		fi, err := os.Lstat(from)
		if err != nil {
			return err
		}
		switch {
		case fi.Mode()&os.ModeSymlink != 0:
			continue
		case fi.IsDir():
			if err := copyTree(from, to); err != nil {
				return err
			}
		case fi.Mode().IsRegular():
			if err := copyFile(from, to); err != nil {
				return fmt.Errorf("copiar %s: %w", from, err)
			}
		default:
			return fmt.Errorf("archivo no regular: %s", from)
		}
	}
	return nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}
