package mcp

import (
	"context"
	"runtime"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	"github.com/migueel15/dory/internal/version"
)

func addDiagnostics(ts *toolset, s *Deps) {
	ts.group("diagnostics", toolindex.ScopeAll)
	add(ts, "dory_screenshot", "Capture the real Dory window that sent this turn, only when the user explicitly requests it. Visible content may be sensitive: never capture other windows or substitute a browser tab for a missing client. Web clients require tab selection.", func(ctx context.Context, _ struct{}) (any, error) {
		id, err := threadID(ctx, "")
		if err != nil {
			return nil, err
		}
		png, err := s.Runtime.CaptureClient(ctx, id, s.Notify)
		return pngImage(png), err
	})
	add(ts, "dory_diagnostics", "Report this node's version, active threads and agents, queues, current thread service ports and recent failure codes. No message bodies or command lines.", func(ctx context.Context, _ struct{}) (any, error) {
		id, err := threadID(ctx, "")
		if err != nil {
			return nil, err
		}
		threads, err := s.Store.Threads().ListAll(ctx, data.Filter{Fields: map[string]any{"node_id": s.Node.ID}})
		if err != nil {
			return nil, err
		}
		active := []map[string]any{}
		for _, t := range threads {
			running := s.Runtime.Running(t.ID)
			queued := len(s.Runtime.Queue(t.ID))
			if !running && queued == 0 && t.ID != id {
				continue
			}
			active = append(active, map[string]any{"id": t.ID, "parent_id": t.ParentID, "model": t.Model, "provider": t.Provider, "status": t.Status, "running": running, "queued": queued})
		}
		services := []map[string]int{}
		for _, svc := range s.Runtime.ThreadServices(id) {
			services = append(services, map[string]int{"pid": svc.PID, "port": svc.Port})
		}
		failures, err := s.Runtime.RecentFailures(ctx)
		if err != nil {
			return nil, err
		}
		return map[string]any{"node": s.Node.Name, "node_id": s.Node.ID, "os": runtime.GOOS, "version": version.Read().Short, "threads": active, "thread_id": id, "services": services, "recent_failures": failures, "client_failures_at_send": s.Runtime.ClientFailures(id)}, nil
	})
}
