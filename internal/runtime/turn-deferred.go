package runtime

import (
	"context"
	"log"
)

// DeferAfterTurn runs fn once the thread ends its current turn and stores its
// reply, or at once when no turn is running. It is how a tool that acts on the
// thread calling it waits: archiving that thread during its own turn would
// stop the agent before it can answer.
func (m *Manager) DeferAfterTurn(threadID string, fn func()) {
	if fn == nil {
		return
	}
	if !m.Running(threadID) {
		go fn()
		return
	}
	m.deferredMu.Lock()
	if m.deferred == nil {
		m.deferred = map[string][]func(){}
	}
	m.deferred[threadID] = append(m.deferred[threadID], fn)
	m.deferredMu.Unlock()
}

// afterTurn runs the callbacks a thread kept for the end of its turn. The
// callbacks run apart from the actor, since they call back into the manager.
func (m *Manager) afterTurn(threadID string) {
	m.deferredMu.Lock()
	fns := m.deferred[threadID]
	delete(m.deferred, threadID)
	m.deferredMu.Unlock()
	for _, fn := range fns {
		go fn()
	}
}

// Note leaves a message in the thread, so work a deferred action could not
// finish stays visible where the user works.
func (m *Manager) Note(ctx context.Context, threadID, text string) {
	if _, err := m.local(ctx, threadID); err != nil {
		log.Printf("runtime: note in %s: %v", threadID, err)
		return
	}
	m.save(ctx, Message{ID: newRunID(), ThreadID: threadID, Role: "system", Text: text, Status: "failed", CreatedAt: now()})
}
