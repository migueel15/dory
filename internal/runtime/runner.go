package runtime

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"log"
	"slices"
	"sync/atomic"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/i18n"
)

// threadRunner is the actor of one thread: a goroutine that owns everything
// that changes while the thread works (the open turn, its queue, the pending
// requests and settings). Callers never touch that state; they send a command
// and wait for its answer, so the life cycle of a turn has no races.
type threadRunner struct {
	m    *Manager
	id   string
	cmds chan *command
	done chan struct{}
	// queued is whether the last recorded queue had messages.
	queued bool

	// view is the last state the actor published, for readers that must not
	// wait for the actor (Running, Queue, Pending, Active).
	view atomic.Pointer[runnerView]

	// Everything below belongs to the actor goroutine.
	state  runnerState
	cancel context.CancelFunc
	// runID names the open turn, so a late report of an old one is ignored.
	origin  *peerapi.ClientSnapshot
	runID   string
	session Session
	queue   []Queued
	// A cancelled workspace setup belongs to the thread, not the prompt.
	resumePrep func(context.Context) error
	// drainAfterStop allows the next message after steering or a successful
	// interrupt. Answers whose cancellation failed must stay queued.
	drainAfterStop bool
	// blockedReason freezes the thread (e.g. "usage_limit" or "sync_failed"):
	// queued messages do not drain and new messages queue without starting
	// until resumed.
	blockedReason string
	blockedDetail string
	blockedBranch string
	prepPhase     string
	prepBranch    string
	// current is the message of the open turn, so a usage-limit failure before
	// any output can return it to the head of the queue.
	current *Queued
	pending *ThreadSettings
	// waiters hold the ask_user calls waiting for the user, by request id.
	waiters map[string]chan [][]string
	// secrets hold the request_secret calls waiting for the user.
	secrets map[string]secretWaiter
	// native are the requests the harness of the open turn made.
	native map[string]bool
	// deliveries holds, per delivery in flight, the interrupts seen when it
	// started; answering is the question the starting turn answers.
	deliveries map[string]int
	interrupts int
	answering  string
	// starter waits for the turn being started, if a caller does.
	starter chan error
}

type runnerState int

const (
	// stateIdle: no turn. A queue loaded after a restart waits here.
	stateIdle runnerState = iota
	// stateStarting: the turn is being prepared outside the actor, which
	// keeps answering: an interrupt here stops the turn as soon as it starts.
	stateStarting
	// stateRunning: a turn is in progress.
	stateRunning
	// stateWaitingInput: the turn waits for the user to answer a question,
	// a permission or a secret.
	stateWaitingInput
	// stateStopping: the turn was cancelled and its end is pending.
	stateStopping
)

func (s runnerState) String() string {
	return [...]string{"idle", "starting", "running", "waiting_input", "stopping"}[s]
}

// busy says a turn exists, whatever its phase.
func (s runnerState) busy() bool { return s != stateIdle }

// runnerView is what other goroutines may read about a runner.
type runnerView struct {
	origin        *peerapi.ClientSnapshot
	State         runnerState
	Queue         []Queued
	Pending       *ThreadSettings
	BlockedReason string
	BlockedDetail string
	BlockedBranch string
	PrepPhase     string
	PrepBranch    string
}

type cmdKind int

const (
	cmdSend cmdKind = iota
	cmdEditQueued
	cmdPauseQueued
	cmdCancelQueued
	cmdSteer
	cmdInterrupt
	cmdAnswer
	cmdAnswerSecret
	cmdConfigure
	cmdResume
	cmdClear
	cmdAsk
	cmdForgetAsk
	cmdWithdrawAsks
	cmdAskSecret
	cmdForgetSecret
	cmdRequestOpened
	cmdTurnEnded
	cmdStarted
	cmdAskAsync
	cmdAnswerAsync
	cmdCancelAsync
	cmdDelivered
	cmdDropRewound
	cmdSettle
	cmdReconcile
	cmdPrepPhase
)

// command is one order for the actor. Fields are used by the kinds that need
// them; the answer comes back on reply.
type command struct {
	kind cmdKind
	ctx  context.Context
	// once drops a send whose message already arrived.
	once bool

	queued Queued
	// steer sends queued ahead of the open turn, which stops for it.
	steer bool
	// async returns as soon as the turn is accepted without waiting for the harness to start.
	async    bool
	run      string
	text     string
	files    []Attachment
	hasFiles bool
	paused   bool

	req     string
	answers [][]string
	values  map[string]string
	decline bool
	prompt  SecretPrompt

	settings ThreadSettings
	// force is Configure from the user, which applies at once except a
	// provider switch; an agent's change waits for a running turn.
	deferred bool

	thread   data.Thread
	outcome  turnOutcome
	ask      *asyncQuestion
	delivery harness.DeliveryStatus
	code     string

	// started is the turn a start prepared, or startErr why it failed.
	started    startedTurn
	startErr   error
	syncFailed bool
	skipSync   bool
	prepPhase  string
	prepBranch string
	resumePrep func(context.Context) error

	reply chan result
}

// result is the answer to a command.
type result struct {
	err    error
	thread data.Thread
	// applied says when a configuration took effect.
	applied string
	// answers and secret are the channels an ask hands back.
	req     string
	answers chan [][]string
	secret  chan secretReply
	// starting, when set, gives the outcome of the start of a turn; do waits
	// for it outside the actor.
	starting chan error
}

type handler func(r *threadRunner, c *command) result

type transition struct {
	state runnerState
	kind  cmdKind
}

// transitions is the table of the state machine: what each command does in
// each state. A pair that is not listed is refused with an error and leaves
// the state as it was.
var transitions = map[transition]handler{}

func on(kind cmdKind, h handler, states ...runnerState) {
	for _, s := range states {
		transitions[transition{s, kind}] = h
	}
}

var (
	anyState    = []runnerState{stateIdle, stateStarting, stateRunning, stateWaitingInput, stateStopping}
	turnStates  = []runnerState{stateRunning, stateWaitingInput}
	busyStates  = []runnerState{stateStarting, stateRunning, stateWaitingInput, stateStopping}
	errNotQueue = ErrNotFound
)

func init() {
	// A message starts a turn when idle and waits in the queue otherwise.
	on(cmdSend, (*threadRunner).startNow, stateIdle)
	on(cmdSend, (*threadRunner).enqueue, busyStates...)
	on(cmdEditQueued, (*threadRunner).editQueued, anyState...)
	on(cmdPauseQueued, (*threadRunner).pauseQueued, anyState...)
	on(cmdCancelQueued, (*threadRunner).cancelQueued, anyState...)
	// Steering stops the turn to run the chosen message; when idle (a queue
	// kept over a restart) it just runs it.
	on(cmdSteer, (*threadRunner).steerIdle, stateIdle)
	on(cmdSteer, (*threadRunner).steer, stateStarting, stateRunning, stateWaitingInput)
	on(cmdSteer, (*threadRunner).steerStopping, stateStopping)
	on(cmdInterrupt, (*threadRunner).interrupt, anyState...)
	on(cmdAnswer, (*threadRunner).answer, anyState...)
	on(cmdAnswerSecret, (*threadRunner).answerSecret, anyState...)
	on(cmdConfigure, (*threadRunner).configureNow, stateIdle)
	on(cmdConfigure, (*threadRunner).configureBusy, busyStates...)
	on(cmdResume, (*threadRunner).resume, stateIdle)
	on(cmdClear, (*threadRunner).clear, stateIdle)
	on(cmdAsk, (*threadRunner).ask, anyState...)
	on(cmdForgetAsk, (*threadRunner).forgetAsk, anyState...)
	on(cmdWithdrawAsks, (*threadRunner).withdrawAsks, anyState...)
	on(cmdAskSecret, (*threadRunner).askSecret, anyState...)
	on(cmdForgetSecret, (*threadRunner).forgetSecret, anyState...)
	on(cmdRequestOpened, (*threadRunner).requestOpened, turnStates...)
	on(cmdTurnEnded, (*threadRunner).turnEnded, turnStates...)
	on(cmdTurnEnded, (*threadRunner).turnEnded, stateStopping)
	on(cmdStarted, (*threadRunner).started, stateStarting, stateStopping)
	on(cmdAskAsync, (*threadRunner).askAsync, anyState...)
	on(cmdAnswerAsync, (*threadRunner).answerAsync, anyState...)
	on(cmdCancelAsync, (*threadRunner).cancelAsync, anyState...)
	on(cmdDelivered, (*threadRunner).delivered, anyState...)
	on(cmdDropRewound, (*threadRunner).dropRewound, anyState...)
	on(cmdSettle, (*threadRunner).settleStarted, anyState...)
	on(cmdReconcile, (*threadRunner).reconcile, anyState...)
	on(cmdPrepPhase, (*threadRunner).setPrepPhase, anyState...)
}

var (
	// ErrThreadBusy is a command that needs the thread to be idle.
	ErrThreadBusy = ErrBusy
	// ErrRequestNotPending is an answer to a request that is gone.
	ErrRequestNotPending = ErrNoRequest
	errBadState          = apperr.New(apperr.Busy, "the thread cannot do that in its current state")
)

// refused is the error of a command that has no transition in the state.
func refused(kind cmdKind) error {
	switch kind {
	case cmdClear:
		return ErrThreadBusy
	case cmdAnswer, cmdAnswerSecret, cmdRequestOpened:
		return ErrRequestNotPending
	}
	return errBadState
}

func (m *Manager) newRunner(id string) *threadRunner {
	r := &threadRunner{m: m, id: id, cmds: make(chan *command), done: make(chan struct{}),
		waiters: map[string]chan [][]string{}, secrets: map[string]secretWaiter{}, native: map[string]bool{}, deliveries: map[string]int{}}
	r.queue = m.loadQueue(id)
	r.publishView()
	return r
}

// runner returns the actor of a thread, creating it when needed.
func (m *Manager) runner(id string) *threadRunner {
	m.runnersMu.Lock()
	defer m.runnersMu.Unlock()
	r := m.runners[id]
	if r == nil {
		r = m.newRunner(id)
		m.runners[id] = r
		go r.loop()
	}
	return r
}

// lookup returns the actor of a thread only if it exists.
func (m *Manager) lookup(id string) *threadRunner {
	m.runnersMu.Lock()
	defer m.runnersMu.Unlock()
	return m.runners[id]
}

// do sends a command to the actor of a thread and waits for its answer. An
// actor that ended for being idle is replaced by a new one.
func (m *Manager) do(id string, c *command) result {
	if c.reply == nil {
		c.reply = make(chan result, 1)
	}
	for {
		r := m.runner(id)
		select {
		case r.cmds <- c:
			res := <-c.reply
			if res.starting != nil {
				res.err = <-res.starting
			}
			return res
		case <-r.done:
		}
	}
}

func (r *threadRunner) publishView() {
	v := &runnerView{
		origin:        r.origin,
		State:         r.state,
		Queue:         slices.Clone(r.queue),
		BlockedReason: r.blockedReason,
		BlockedDetail: r.blockedDetail,
		BlockedBranch: r.blockedBranch,
		PrepPhase:     r.prepPhase,
		PrepBranch:    r.prepBranch,
	}
	if r.pending != nil {
		p := *r.pending
		v.Pending = &p
	}
	r.view.Store(v)
}

func (r *threadRunner) setPrepPhase(c *command) result {
	if r.prepPhase == c.prepPhase && r.prepBranch == c.prepBranch {
		return result{}
	}
	r.prepPhase = c.prepPhase
	r.prepBranch = c.prepBranch
	r.publishView()
	r.m.emitJSON(context.Background(), r.id, EventSettings, map[string]any{
		"prep_phase":  r.prepPhase,
		"prep_branch": r.prepBranch,
	})
	return result{}
}

func (r *threadRunner) setState(s runnerState) {
	r.state = s
	r.publishView()
}

// waiting is true while something the user must answer is open.
func (r *threadRunner) waiting() bool {
	return len(r.waiters)+len(r.secrets)+len(r.native) > 0
}

// settle moves between Running and WaitingInput as requests open and close.
func (r *threadRunner) settle() {
	switch {
	case r.state == stateRunning && r.waiting():
		r.setState(stateWaitingInput)
	case r.state == stateWaitingInput && !r.waiting():
		r.setState(stateRunning)
	}
}

func (r *threadRunner) loop() {
	defer close(r.done)
	timer := time.NewTimer(r.m.runnerIdle)
	defer timer.Stop()
	for {
		select {
		case c := <-r.cmds:
			c.reply <- r.handle(c)
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			timer.Reset(r.m.runnerIdle)
		case <-timer.C:
			if r.state == stateIdle && len(r.queue) == 0 && !r.waiting() {
				// Keep an interrupted workspace resumable until the next send
				// or until the thread leaves this node.
				if r.resumePrep != nil {
					if th, err := r.m.local(context.Background(), r.id); err == nil && th.ArchivedAt == nil {
						timer.Reset(r.m.runnerIdle)
						continue
					}
				}
				// Leave the registry first: whoever already holds this
				// runner sees done closed and asks for a new one.
				r.m.runnersMu.Lock()
				if r.m.runners[r.id] == r {
					delete(r.m.runners, r.id)
				}
				r.m.runnersMu.Unlock()
				return
			}
			timer.Reset(r.m.runnerIdle)
		}
	}
}

func (r *threadRunner) handle(c *command) result {
	if c.once && r.received(c.queued.RunID) {
		return result{}
	}
	h, ok := transitions[transition{r.state, c.kind}]
	if !ok {
		return result{err: refused(c.kind)}
	}
	return h(r, c)
}

// received reports whether a message its client named already arrived: it is
// running, waits in the queue or is in the history.
func (r *threadRunner) received(run string) bool {
	if r.runID == run || r.index(run) >= 0 {
		return true
	}
	var found bool
	if err := r.m.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM thread_messages WHERE id = ? AND thread_id = ?)`, run+":user", r.id).Scan(&found); err != nil {
		log.Printf("runtime: look up message %s of %s: %v", run, r.id, err)
	}
	return found
}

// ---- queue

// persist stores the queue so a restart keeps it.
func (r *threadRunner) persist() {
	r.publishView()
	if err := r.m.saveQueue(r.id, r.queue, nil); err != nil {
		log.Printf("runtime: save queue of %s: %v", r.id, err)
	}
	if len(r.queue) == 0 && !r.queued {
		return
	}
	r.queued = len(r.queue) > 0
	r.m.emitJSON(context.Background(), r.id, EventQueueChanged, map[string]any{"queue": slices.Clone(r.queue)})
}

func (m *Manager) loadQueue(id string) []Queued {
	// An answer only counts while its question still waits for this entry.
	rows, err := m.db.Query(`SELECT run_id, text, files, sender_thread_id, question_id FROM thread_queue e WHERE thread_id = ?
		AND (question_id = '' OR EXISTS(SELECT 1 FROM thread_questions q WHERE q.id = e.question_id AND q.thread_id = e.thread_id AND q.state = ? AND q.queued_run_id = e.run_id))
		ORDER BY position`, id, questionQueued)
	if err != nil {
		log.Printf("runtime: load queue of %s: %v", id, err)
		return nil
	}
	defer rows.Close()
	var out []Queued
	for rows.Next() {
		var q Queued
		var files string
		if rows.Scan(&q.RunID, &q.Text, &files, &q.Sender, &q.Question) == nil {
			_ = json.Unmarshal([]byte(files), &q.Files)
			out = append(out, q)
		}
	}
	return out
}

// saveQueue replaces the stored queue; also writes in the same transaction.
func (m *Manager) saveQueue(id string, queue []Queued, also func(*sql.Tx) error) error {
	tx, err := m.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`DELETE FROM thread_queue WHERE thread_id = ?`, id); err != nil {
		return err
	}
	at := now()
	for i, q := range queue {
		files, _ := json.Marshal(q.Files)
		if _, err = tx.Exec(`INSERT INTO thread_queue(thread_id, run_id, position, text, files, sender_thread_id, created_at, question_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			id, q.RunID, i, q.Text, string(files), q.Sender, at, q.Question); err != nil {
			return err
		}
	}
	if also != nil {
		if err := also(tx); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (r *threadRunner) enqueue(c *command) result {
	if c.queued.implementation != nil {
		return result{err: ErrBusy}
	}
	r.queue = append(r.queue, c.queued)
	r.persist()
	if !c.steer {
		return result{}
	}
	c.run = c.queued.RunID
	if r.state == stateStopping {
		return r.steerStopping(c)
	}
	return r.steer(c)
}

func (r *threadRunner) index(run string) int {
	return slices.IndexFunc(r.queue, func(q Queued) bool { return q.RunID == run })
}

func (r *threadRunner) editQueued(c *command) result {
	i := r.index(c.run)
	if i < 0 {
		return result{err: errNotQueue}
	}
	if r.queue[i].Question != "" {
		return result{err: errBadState}
	}
	wasPaused := r.queue[i].Paused
	r.queue[i].Text = c.text
	if c.hasFiles {
		r.queue[i].Files = c.files
	}
	r.queue[i].Paused = false
	r.persist()
	if wasPaused && r.state == stateIdle && len(r.queue) > 0 && !r.queue[0].Paused {
		return r.startHead()
	}
	return result{}
}

func (r *threadRunner) pauseQueued(c *command) result {
	i := r.index(c.run)
	if i < 0 {
		return result{err: errNotQueue}
	}
	if r.queue[i].Question != "" {
		return result{err: errBadState}
	}
	wasPaused := r.queue[i].Paused
	r.queue[i].Paused = c.paused
	r.persist()
	if !c.paused && wasPaused && r.state == stateIdle && len(r.queue) > 0 && !r.queue[0].Paused {
		return r.startHead()
	}
	return result{}
}

func (r *threadRunner) cancelQueued(c *command) result {
	i := r.index(c.run)
	if i < 0 {
		return result{err: errNotQueue}
	}
	wasPaused := r.queue[i].Paused
	question := r.queue[i].Question
	rest := slices.Delete(slices.Clone(r.queue), i, i+1)
	if question != "" {
		if err := r.cancelAnswers(rest, true, question); err != nil {
			return result{err: err}
		}
	}
	r.queue = rest
	r.persist()
	if wasPaused && r.state == stateIdle && len(r.queue) > 0 && !r.queue[0].Paused {
		return r.startHead()
	}
	return result{}
}

func (r *threadRunner) startHead() result {
	for len(r.queue) > 0 && !r.queue[0].Paused {
		waiting := len(r.queue)
		if next, ok := r.take(r.queue[0].RunID); ok {
			if res := r.begin(context.Background(), next, false); res.err != nil {
				r.m.setStatus(context.Background(), r.id, "error", res.err.Error())
			}
			return result{}
		}
		if len(r.queue) == waiting {
			break
		}
	}
	return result{}
}

func (r *threadRunner) toHead(run string) error {
	i := r.index(run)
	if i < 0 {
		return errNotQueue
	}
	head := r.queue[i]
	head.Paused = false
	r.queue = append([]Queued{head}, slices.Delete(r.queue, i, i+1)...)
	r.persist()
	return nil
}

func (r *threadRunner) steer(c *command) result {
	// An answer never stops a turn.
	if i := r.index(c.run); i >= 0 && r.queue[i].Question != "" {
		return result{err: errBadState}
	}
	if err := r.toHead(c.run); err != nil {
		return result{err: err}
	}
	r.drainAfterStop = true
	r.stop()
	return result{}
}

func (r *threadRunner) steerStopping(c *command) result {
	// An answer never stops a turn.
	if i := r.index(c.run); i >= 0 && r.queue[i].Question != "" {
		return result{err: errBadState}
	}
	if err := r.toHead(c.run); err != nil {
		return result{err: err}
	}
	r.drainAfterStop = true
	return result{}
}

func (r *threadRunner) steerIdle(c *command) result {
	if err := r.toHead(c.run); err != nil {
		return result{err: err}
	}
	next, ok := r.take(c.run)
	if !ok {
		if r.index(c.run) < 0 {
			return result{err: errNotQueue}
		}
		return result{err: apperr.New(apperr.Unavailable, "the queued message could not be saved")}
	}
	return r.begin(c.ctx, next, true)
}

// cancelAnswers stores the queue without some answers and cancels their
// questions in one write: a failure leaves both as they were. redraw is false
// when the cards are gone and must not come back.
func (r *threadRunner) cancelAnswers(rest []Queued, redraw bool, ids ...string) error {
	ctx := context.Background()
	var cancelled []asyncQuestion
	for _, id := range ids {
		q, err := r.m.question(ctx, r.id, id)
		if errors.Is(err, ErrRequestNotPending) {
			continue
		}
		if err != nil {
			return err
		}
		q.State, q.ErrorCode = questionCancelled, ""
		cancelled = append(cancelled, q)
	}
	err := r.m.saveQueue(r.id, rest, func(tx *sql.Tx) error {
		for i := range cancelled {
			if err := updateQuestion(ctx, tx, &cancelled[i]); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		log.Printf("runtime: cancel answers of %s: %v", r.id, err)
		return apperr.New(apperr.Unavailable, "the answer could not be cancelled")
	}
	for _, q := range cancelled {
		if !redraw {
			break
		}
		r.m.save(ctx, q.card())
	}
	r.m.syncPendingQuestions(ctx, r.id)
	return nil
}

// take removes the message about to run. An answer leaves the queue and is
// reserved in one write: if that fails it stays queued and nothing starts, so
// a restart cannot send it a second time.
func (r *threadRunner) take(run string) (Queued, bool) {
	i := r.index(run)
	if i < 0 {
		return Queued{}, false
	}
	next := r.queue[i]
	rest := slices.Delete(slices.Clone(r.queue), i, i+1)
	if next.Question != "" {
		ctx := context.Background()
		q, err := r.m.question(ctx, r.id, next.Question)
		if errors.Is(err, ErrRequestNotPending) || err == nil && (q.State != questionQueued || q.QueuedRunID != next.RunID) {
			// A leftover entry: its question no longer waits for it.
			r.queue = rest
			r.persist()
			return Queued{}, false
		}
		if err == nil {
			q.State, q.QueuedRunID, q.ErrorCode = questionDispatching, next.RunID, ""
			err = r.m.saveQueue(r.id, rest, func(tx *sql.Tx) error { return updateQuestion(ctx, tx, &q) })
		}
		if err != nil {
			log.Printf("runtime: take queued answer of %s: %v", r.id, err)
			r.publishView()
			return Queued{}, false
		}
	}
	r.queue = rest
	r.persist()
	return next, true
}

// stop cancels the open turn; its end arrives as cmdTurnEnded.
func (r *threadRunner) stop() {
	if r.cancel != nil {
		r.cancel()
	}
	r.setState(stateStopping)
}

func (r *threadRunner) interrupt(c *command) result {
	r.interrupts++
	r.blockedReason = ""
	r.blockedDetail = ""
	r.blockedBranch = ""
	r.prepPhase = ""
	r.prepBranch = ""
	r.current = nil
	var answers []Queued
	var ids []string
	for _, q := range r.queue {
		if q.Question != "" {
			answers, ids = append(answers, q), append(ids, q.Question)
		}
	}
	// The turn stops whatever happens to the answers: those that could not be
	// cancelled stay queued, and a stopped turn does not send them.
	var err error
	if len(ids) > 0 {
		err = r.cancelAnswers(nil, true, ids...)
	}
	r.queue = nil
	if err != nil {
		r.queue = answers
	}
	r.persist()
	if r.state.busy() {
		// Once the old queue is cleared, anything sent while the provider
		// winds down belongs to the next turn.
		r.drainAfterStop = err == nil
		r.stop()
	}
	return result{err: err}
}

// ---- turns

func (r *threadRunner) startNow(c *command) result {
	if (r.blockedReason != "" || (len(r.queue) > 0 && r.queue[0].Paused)) && !c.steer {
		return r.enqueue(c)
	}
	if c.steer {
		r.blockedReason = ""
	}
	return r.begin(c.ctx, c.queued, !c.async)
}

// begin starts a turn. The turn outlives the caller's context. Launching the
// harness can take a while, so it runs outside the actor, which hears of it
// with cmdStarted; a caller that waits gets the outcome through starting.
func (r *threadRunner) begin(ctx context.Context, q Queued, wait bool) result {
	t, err := r.m.local(ctx, r.id)
	if err != nil {
		r.m.questionOutcome(r.id, q.Question, questionFailed, "start_failed")
		return result{err: err}
	}
	if q.beforeStart == nil {
		q.beforeStart = r.resumePrep
	}
	r.resumePrep = nil
	cur := q
	cur.implementation = nil // retries use the committed thread settings
	cur.beforeStart = nil    // a quota retry must not recreate the workspace
	r.current = &cur
	r.origin, r.runID, r.answering = q.origin, q.RunID, q.Question
	r.m.questionOutcome(r.id, q.Question, questionDispatching, "")
	r.setState(stateStarting)
	turnCtx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	r.cancel, r.starter = cancel, nil
	var res result
	if wait {
		r.starter = make(chan error, 1)
		res.starting = r.starter
	} else {
		if !q.userSaved {
			q.startedAt = now()
			q.userSaved = true
			r.m.saveUserMessage(turnCtx, t.ID, q, q.startedAt)
		}
		r.m.setStatus(turnCtx, t.ID, "working", "")
	}
	go func() {
		if q.beforeStart != nil {
			prepCtx := WithSkipSync(turnCtx, q.skipSync)
			prepCtx = WithPrepPhase(prepCtx, func(phase, branch string) {
				r.m.do(r.id, &command{kind: cmdPrepPhase, prepPhase: phase, prepBranch: branch})
			})
			err := q.beforeStart(prepCtx)
			r.m.do(r.id, &command{kind: cmdPrepPhase, prepPhase: "", prepBranch: ""})
			if err != nil {
				cmd := &command{kind: cmdStarted, ctx: turnCtx, thread: t, startErr: err}
				if apperr.CodeOf(err) == apperr.SyncFailed {
					cmd.resumePrep = q.beforeStart
					cmd.syncFailed = true
				} else if turnCtx.Err() != nil || errors.Is(err, context.DeadlineExceeded) {
					cmd.resumePrep = q.beforeStart
					if errors.Is(err, context.DeadlineExceeded) {
						cmd.startErr = errors.New(i18n.Text("turn.preparation_timeout"))
					}
				}
				r.m.do(r.id, cmd)
				return
			}
			if err := turnCtx.Err(); err != nil {
				r.m.do(r.id, &command{kind: cmdStarted, ctx: turnCtx, thread: t, startErr: err})
				return
			}
			if refreshed, err := r.m.local(turnCtx, r.id); err == nil {
				t = refreshed
			}
		}
		run, err := r.m.start(turnCtx, t, q)
		r.m.do(r.id, &command{kind: cmdStarted, ctx: turnCtx, thread: t, started: run, startErr: err})
	}()
	return res
}

// started takes the outcome of a start. A turn stopped while it started
// follows on to its end; a start that failed leaves the thread idle.
func (r *threadRunner) started(c *command) result {
	starter := r.starter
	r.starter = nil
	answer := func(err error) {
		if starter != nil {
			starter <- err
		}
	}
	answering := r.answering
	r.answering = ""
	if c.startErr != nil {
		r.resumePrep = c.resumePrep
		r.prepPhase = ""
		r.prepBranch = ""
		r.m.questionOutcome(r.id, answering, questionFailed, "start_failed")
		r.cancel()
		r.cancel = nil
		if r.state == stateStopping {
			// Interrupted or steered before the harness ran: end it as an
			// interrupted turn, which also runs a steered message.
			if starter == nil {
				r.m.save(context.Background(), Message{ID: newRunID(), ThreadID: r.id, RunID: r.runID, Role: "interrupt", Code: "turn.interrupted", CreatedAt: now()})
			}
			answer(nil)
			return r.turnEnded(&command{thread: c.thread, outcome: turnOutcome{status: "idle", interrupted: true}})
		}
		if c.syncFailed {
			bg := context.Background()
			r.blockedReason = "sync_failed"
			if ae := apperr.As(c.startErr); ae != nil {
				r.blockedDetail, _ = ae.Params["detail"].(string)
				r.blockedBranch, _ = ae.Params["branch"].(string)
			}
			if r.current != nil {
				cur := *r.current
				cur.userSaved = true
				cur.skipSync = false
				r.queue = append([]Queued{cur}, r.queue...)
				r.current = nil
				r.persist()
			}
			r.setState(stateIdle)
			r.m.setStatus(bg, r.id, "error", c.startErr.Error())
			r.m.emitJSON(bg, r.id, EventSettings, map[string]any{
				"blocked_reason": r.blockedReason,
				"blocked_detail": r.blockedDetail,
				"blocked_branch": r.blockedBranch,
				"prep_phase":     "",
				"prep_branch":    "",
			})
			if c.thread.ParentID != nil {
				detail := r.blockedDetail
				if detail == "" {
					detail = c.startErr.Error()
				}
				go r.m.notifyParentFailure(bg, c.thread, detail)
			}
			answer(c.startErr)
			return result{}
		}
		r.setState(stateIdle)
		if starter == nil {
			bg := context.Background()
			r.m.setStatus(bg, r.id, "error", c.startErr.Error())
			r.m.save(bg, Message{ID: newRunID(), ThreadID: r.id, Role: "system", Text: c.startErr.Error(), Status: "failed", CreatedAt: now()})
			if c.thread.ParentID != nil {
				go r.m.notifyParentFailure(bg, c.thread, c.startErr.Error())
			}
		}
		answer(c.startErr)
		return result{}
	}
	r.session, r.runID = c.started.session, c.started.run
	if r.state == stateStarting {
		r.setState(stateRunning)
	}
	go r.follow(c.ctx, c.started)
	answer(nil)
	return result{}
}

// follow records the turn and then tells the actor it ended.
func (r *threadRunner) follow(ctx context.Context, run startedTurn) {
	out := r.m.record(ctx, run, func(req harness.Request) {
		// Asynchronous: the actor may be answering through this very turn.
		go r.m.do(r.id, &command{kind: cmdRequestOpened, req: req.ID, run: run.run})
	})
	out.interrupted = ctx.Err() != nil
	r.m.do(r.id, &command{kind: cmdTurnEnded, thread: run.thread, outcome: out})
}

func (r *threadRunner) requestOpened(c *command) result {
	if c.run == r.runID {
		r.native[c.req] = true
		r.settle()
	}
	return result{}
}

// turnEnded closes the turn: settings an agent chose apply, the thread
// state is stored and the next queued message starts.
func (r *threadRunner) turnEnded(c *command) result {
	m, t, out := r.m, c.thread, c.outcome
	bg := context.Background()
	r.session, r.cancel = nil, nil
	current := r.current
	r.current = nil
	// The process is gone: nothing can answer its requests any more.
	clear(r.native)
	drain := !out.interrupted || r.drainAfterStop
	r.drainAfterStop = false
	frozen := out.usageLimit && !out.interrupted
	if frozen {
		r.blockedReason = "usage_limit"
		if current != nil && (out.notSent || !out.hadOutput) {
			current.userSaved = true
			r.queue = append([]Queued{*current}, r.queue...)
			r.persist()
		}
	}
	var next *Queued
	for next == nil && !frozen && drain && len(r.queue) > 0 {
		if r.queue[0].Paused {
			break
		}
		waiting := len(r.queue)
		if q, ok := r.take(r.queue[0].RunID); ok {
			next = &q
		} else if len(r.queue) == waiting {
			break // it could not be saved
		}
	}
	var configured error
	hadPending := r.pending != nil
	if r.pending != nil {
		settings := *r.pending
		r.pending = nil
		_, configured = m.applySettings(bg, r.id, settings, false)
	}
	r.setState(stateIdle)
	m.setStatus(bg, r.id, out.status, out.failure)
	if hadPending || frozen {
		m.emitJSON(bg, r.id, EventSettings, map[string]any{"pending": false, "blocked_reason": r.blockedReason})
	}
	if configured != nil {
		m.save(bg, Message{ID: newRunID(), ThreadID: r.id, Role: "system", Code: "model.change_failed", Params: map[string]any{"error": configured.Error()}, Status: "failed", CreatedAt: now()})
	}
	if next == nil && (t.ParentID != nil || t.CaptainID != nil) {
		m.notifyParent(bg, t, out.status, out.interrupted)
	}
	if next == nil && IsCaptain(t) {
		m.maybeNudgeUnansweredCaptain(bg, t, current, out)
	}
	if next == nil {
		// The reply is stored and the turn is over: a tool that deferred its
		// action on this thread, such as thread_archive of this same thread,
		// runs now.
		m.afterTurn(r.id)
	}
	if next != nil {
		if res := r.begin(bg, *next, false); res.err != nil {
			m.setStatus(bg, r.id, "error", res.err.Error())
		}
	}
	return result{}
}

// ---- requests

func (r *threadRunner) ask(c *command) result {
	req := newRunID()
	ch := make(chan [][]string, 1)
	r.waiters[req] = ch
	r.settle()
	return result{req: req, answers: ch}
}

func (r *threadRunner) forgetAsk(c *command) result {
	delete(r.waiters, c.req)
	r.settle()
	return result{}
}

// withdrawAsks drops the ask_user calls the agent gave up on: closing their
// channel tells each waiting Ask to withdraw its question.
func (r *threadRunner) withdrawAsks(c *command) result {
	for req, ch := range r.waiters {
		delete(r.waiters, req)
		close(ch)
	}
	r.settle()
	return result{}
}

func (r *threadRunner) askSecret(c *command) result {
	req := newRunID()
	ch := make(chan secretReply, 1)
	r.secrets[req] = secretWaiter{prompt: c.prompt, reply: ch}
	r.settle()
	return result{req: req, secret: ch}
}

func (r *threadRunner) forgetSecret(c *command) result {
	delete(r.secrets, c.req)
	r.settle()
	return result{}
}

func (r *threadRunner) answer(c *command) result {
	if w, ok := r.waiters[c.req]; ok {
		// An ask_user call: its tool call returns the answers.
		delete(r.waiters, c.req)
		w <- c.answers
		r.settle()
		return result{err: r.m.resolved(c.ctx, r.id, c.req)}
	}
	var exists bool
	if err := r.m.db.QueryRowContext(c.ctx, `SELECT EXISTS(SELECT 1 FROM thread_requests WHERE id = ? AND thread_id = ? AND kind <> 'secret')`, c.req, r.id).Scan(&exists); err != nil {
		return result{err: err}
	}
	if r.session == nil || !exists {
		return result{err: ErrRequestNotPending}
	}
	if err := r.session.Respond(c.req, c.answers); err != nil {
		return result{err: err}
	}
	delete(r.native, c.req)
	r.settle()
	return result{err: r.m.resolved(c.ctx, r.id, c.req)}
}

func (r *threadRunner) answerSecret(c *command) result {
	w, ok := r.secrets[c.req]
	if !ok {
		return result{err: ErrRequestNotPending}
	}
	if !c.decline {
		names := secretNames(w.prompt)
		if len(c.values) != len(names) {
			return result{err: ErrSecretFields}
		}
		for _, n := range names {
			if _, ok := c.values[n]; !ok {
				return result{err: ErrSecretFields}
			}
		}
	}
	delete(r.secrets, c.req)
	w.reply <- secretReply{values: c.values, decline: c.decline}
	r.settle()
	return result{err: r.m.resolved(c.ctx, r.id, c.req)}
}

// ---- settings and clear

func (r *threadRunner) configureNow(c *command) result {
	t, err := r.m.applySettings(c.ctx, r.id, c.settings, false)
	return result{err: err, thread: t, applied: AppliedNow}
}

func (r *threadRunner) configureBusy(c *command) result {
	if c.deferred {
		merged := mergeSettings(derefSettings(r.pending), c.settings)
		r.pending = &merged
		r.publishView()
		r.m.emitJSON(c.ctx, r.id, EventSettings, map[string]bool{"pending": true})
		t, _ := r.m.local(c.ctx, r.id)
		return result{thread: t, applied: AppliedAfterTurn}
	}
	if t, isSwitch, err := r.m.validateProviderSwitch(c.ctx, r.id, c.settings); err != nil {
		return result{err: err, thread: t}
	} else if isSwitch {
		merged := mergeSettings(derefSettings(r.pending), c.settings)
		r.pending = &merged
		r.publishView()
		r.m.emitJSON(c.ctx, r.id, EventSettings, map[string]bool{"pending": true})
		return result{thread: t, applied: AppliedAfterTurn}
	}
	t, err := r.m.applySettings(c.ctx, r.id, c.settings, true)
	return result{err: err, thread: t, applied: AppliedNow}
}

func (r *threadRunner) resume(c *command) result {
	t, err := r.m.local(c.ctx, r.id)
	if err != nil {
		return result{err: err}
	}
	if c.settings.Provider != nil || c.settings.Model != nil || c.settings.Effort != nil || c.settings.RuntimeMode != nil {
		t, err = r.m.applySettings(c.ctx, r.id, c.settings, false)
		if err != nil {
			return result{err: err, thread: t}
		}
	}
	r.blockedReason = ""
	r.blockedDetail = ""
	r.blockedBranch = ""
	r.publishView()
	r.m.emitJSON(c.ctx, r.id, EventSettings, map[string]any{"blocked_reason": "", "blocked_detail": "", "blocked_branch": ""})
	if len(r.queue) > 0 {
		if r.queue[0].Paused {
			r.queue[0].Paused = false
			r.persist()
		}
		r.queue[0].skipSync = c.skipSync
		r.startHead()
		return result{thread: t}
	}
	if res := r.begin(context.Background(), Queued{RunID: newRunID(), Text: "Continúa", skipSync: c.skipSync}, false); res.err != nil {
		r.m.setStatus(context.Background(), r.id, "error", res.err.Error())
		return result{err: res.err, thread: t}
	}
	return result{thread: t}
}

func derefSettings(s *ThreadSettings) ThreadSettings {
	if s == nil {
		return ThreadSettings{}
	}
	return *s
}

func (r *threadRunner) clear(c *command) result {
	return result{err: r.m.clearSession(c.ctx, r.id)}
}
