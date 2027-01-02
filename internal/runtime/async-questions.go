package runtime

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"slices"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/harness"
)

// Asynchronous questions never make a thread wait: they live in
// thread_questions, apart from requests and waiters, and their card is derived
// from that row. The actor of the thread decides how each answer travels.

const asyncQuestionRole = "async-question"

// States of an asynchronous question.
const (
	questionOpen        = "open"
	questionDispatching = "dispatching"
	questionQueued      = "queued"
	questionDelivered   = "delivered"
	questionFailed      = "failed"
	questionUncertain   = "uncertain"
	questionCancelled   = "cancelled"
)

var errAnswered = apperr.New(apperr.Conflict, "the question was already answered")

type asyncQuestion struct {
	ID, ThreadID, MessageID, Source, SourceItemID      string
	Provider, SessionID, RunID, ProviderTurnID         string
	State, DeliveryID, QueuedRunID, ErrorCode, Created string
	Questions                                          []Question
	Answers                                            [][]string
}

// AskAsync publishes a question and returns its id at once: the agent goes on
// and gets the answer later as input of the user.
func (m *Manager) AskAsync(ctx context.Context, thread string, questions []Question) (string, error) {
	if _, err := m.local(ctx, thread); err != nil {
		return "", err
	}
	if len(questions) == 0 || slices.ContainsFunc(questions, func(q Question) bool { return strings.TrimSpace(q.Question) == "" }) {
		return "", apperr.New(apperr.Invalid, "a question needs its text")
	}
	res := m.do(thread, &command{kind: cmdAskAsync, ctx: context.WithoutCancel(ctx), ask: &asyncQuestion{Source: "mcp", Questions: questions}})
	return res.req, res.err
}

const questionColumns = `id, thread_id, message_id, source, source_item_id, provider, session_id, run_id, provider_turn_id, questions, answers, state, delivery_id, queued_run_id, error_code, created_at`

func (m *Manager) questionsWhere(ctx context.Context, where string, args ...any) ([]asyncQuestion, error) {
	rows, err := m.db.QueryContext(ctx, `SELECT `+questionColumns+` FROM thread_questions WHERE `+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []asyncQuestion
	for rows.Next() {
		var q asyncQuestion
		var qs, as string
		if err := rows.Scan(&q.ID, &q.ThreadID, &q.MessageID, &q.Source, &q.SourceItemID, &q.Provider, &q.SessionID, &q.RunID, &q.ProviderTurnID,
			&qs, &as, &q.State, &q.DeliveryID, &q.QueuedRunID, &q.ErrorCode, &q.Created); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(qs), &q.Questions)
		_ = json.Unmarshal([]byte(as), &q.Answers)
		out = append(out, q)
	}
	return out, rows.Err()
}

// PendingQuestions returns the open or failed asynchronous questions of a
// thread as requests answerable by their id, oldest first.
func (m *Manager) PendingQuestions(ctx context.Context, thread string) ([]Request, error) {
	qs, err := m.questionsWhere(ctx, `thread_id = ? AND state IN (?, ?) ORDER BY created_at, id`, thread, questionOpen, questionFailed)
	if err != nil {
		return nil, err
	}
	out := make([]Request, 0, len(qs))
	for _, q := range qs {
		questions := slices.Clone(q.Questions)
		for i := range questions {
			questions[i].Answer = nil
		}
		if questions == nil {
			questions = []Question{}
		}
		out = append(out, Request{
			ID:        q.ID,
			ThreadID:  thread,
			Kind:      "question",
			MessageID: q.MessageID,
			Questions: questions,
			CreatedAt: q.Created,
		})
	}
	return out, nil
}

func (m *Manager) question(ctx context.Context, thread, id string) (asyncQuestion, error) {
	qs, err := m.questionsWhere(ctx, `id = ? AND thread_id = ?`, id, thread)
	if err == nil && len(qs) == 0 {
		err = ErrRequestNotPending
	}
	if err != nil {
		return asyncQuestion{}, err
	}
	return qs[0], nil
}

// answered returns the questions with their answers.
func (q asyncQuestion) answered() []Question {
	out := slices.Clone(q.Questions)
	for i := range out {
		out[i].Answer = nil
		if i < len(q.Answers) {
			out[i].Answer = q.Answers[i]
		}
	}
	return out
}

// card is the message of the chat that shows a question.
func (q asyncQuestion) card() Message {
	var lines []string
	for _, x := range q.answered() {
		line := x.Question
		if len(x.Answer) > 0 {
			line += " → " + strings.Join(x.Answer, ", ")
		}
		lines = append(lines, line)
	}
	params := map[string]any{"request_id": q.ID, "state": q.State}
	if q.ErrorCode != "" {
		params["error_code"] = q.ErrorCode
	}
	return Message{ID: q.MessageID, ThreadID: q.ThreadID, RunID: q.RunID, Role: asyncQuestionRole, Code: "question.title",
		Text: strings.Join(lines, "\n"), Status: q.State, CreatedAt: q.Created, Params: params,
		Tool: &ToolCall{Kind: "question", Name: "ask_user_async", Questions: q.answered()}}
}

// text writes the answers as a message of the user, with the questions so it
// stands on its own whatever the agent remembers.
func (q asyncQuestion) text() string {
	type reply struct {
		Question string   `json:"question"`
		Answer   []string `json:"answer"`
	}
	replies := make([]reply, len(q.Questions))
	for i, x := range q.answered() {
		replies[i] = reply{x.Question, x.Answer}
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(replies)
	return "Answer to your earlier asynchronous question:\n" + strings.TrimSpace(b.String())
}

// setQuestion stores the state of a question and redraws its card.
func (m *Manager) setQuestion(ctx context.Context, q *asyncQuestion, state, code string) {
	q.State, q.ErrorCode = state, code
	if err := updateQuestion(ctx, m.db, q); err != nil {
		log.Printf("runtime: question %s: %v", q.ID, err)
		return
	}
	m.save(ctx, q.card())
	m.syncPendingQuestions(ctx, q.ThreadID)
}

// syncPendingQuestions updates the open asynchronous question count on thread_state.
func (m *Manager) syncPendingQuestions(ctx context.Context, thread string) {
	var count int
	if err := m.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM thread_questions WHERE thread_id = ? AND state IN (?, ?)`,
		thread, questionOpen, questionFailed).Scan(&count); err != nil {
		log.Printf("runtime: pending questions of %s: %v", thread, err)
		return
	}
	if err := m.store.SetThreadPendingQuestions(ctx, thread, count); err != nil {
		log.Printf("runtime: set pending questions of %s: %v", thread, err)
		return
	}
	if m.OnStateChange != nil {
		m.OnStateChange(thread)
	}
}

func updateQuestion(ctx context.Context, db interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}, q *asyncQuestion) error {
	answers, _ := json.Marshal(q.Answers)
	_, err := db.ExecContext(ctx, `UPDATE thread_questions SET answers = ?, state = ?, delivery_id = ?, queued_run_id = ?, error_code = ?, updated_at = ? WHERE id = ? AND thread_id = ?`,
		string(answers), q.State, q.DeliveryID, q.QueuedRunID, q.ErrorCode, now(), q.ID, q.ThreadID)
	return err
}

// ---- actor

// askAsync records a question and its card. It does not touch the state of
// the thread.
func (r *threadRunner) askAsync(c *command) result {
	m, q := r.m, *c.ask
	t, err := m.local(c.ctx, r.id)
	if err != nil {
		return result{err: err}
	}
	if q.SourceItemID != "" {
		known, err := m.questionsWhere(c.ctx, `thread_id = ? AND source = ? AND source_item_id = ?`, r.id, q.Source, q.SourceItemID)
		if err != nil {
			return result{err: err}
		}
		if len(known) > 0 {
			// A replay: draw the card again over whatever the adapter wrote.
			m.save(c.ctx, known[0].card())
			return result{req: known[0].ID}
		}
	}
	q.ID, q.ThreadID, q.Provider, q.State, q.Created = "ask-"+newRunID(), r.id, t.Provider, questionOpen, now()
	if r.state.busy() {
		q.RunID = r.runID
	}
	if q.MessageID == "" {
		q.MessageID = q.ID
	}
	for i := range q.Questions {
		q.Questions[i].Answer = nil
	}
	_ = m.db.QueryRowContext(c.ctx, `SELECT session_id FROM thread_runtime WHERE thread_id = ?`, r.id).Scan(&q.SessionID)
	qs, _ := json.Marshal(q.Questions)
	if _, err := m.db.ExecContext(c.ctx, `INSERT INTO thread_questions(`+questionColumns+`, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, '', '', '', ?, ?)`,
		q.ID, r.id, q.MessageID, q.Source, q.SourceItemID, q.Provider, q.SessionID, q.RunID, q.ProviderTurnID, string(qs), q.State, q.Created, q.Created); err != nil {
		return result{err: err}
	}
	card := q.card()
	if !m.persist(c.ctx, &card, "", "") {
		_, _ = m.db.ExecContext(c.ctx, `DELETE FROM thread_questions WHERE id = ?`, q.ID)
		return result{err: apperr.New(apperr.Unavailable, "the question could not be saved")}
	}
	m.publish(Update{ThreadID: r.id, Message: &card})
	m.syncPendingQuestions(c.ctx, r.id)
	if m.OnQuestionAsked != nil {
		m.OnQuestionAsked(r.id, q.ID)
	}
	return result{req: q.ID}
}

// cancelAsync dismisses an open or failed asynchronous question without
// sending anything to the agent.
func (r *threadRunner) cancelAsync(c *command) result {
	m := r.m
	q, err := m.question(c.ctx, r.id, c.req)
	if err != nil {
		return result{err: err}
	}
	if q.State == questionCancelled {
		return result{}
	}
	if q.State != questionOpen && q.State != questionFailed {
		return result{err: errAnswered}
	}
	m.setQuestion(c.ctx, &q, questionCancelled, "")
	return result{}
}

func validAnswers(questions []Question, answers [][]string) bool {
	if len(answers) != len(questions) {
		return false
	}
	for i, a := range answers {
		if len(a) == 0 {
			continue
		}
		if (!questions[i].MultiSelect && len(a) != 1) || slices.ContainsFunc(a, func(s string) bool { return strings.TrimSpace(s) == "" }) {
			return false
		}
	}
	return true
}

// answerAsync reserves the answer of a question and picks its way: into the
// turn that asked it, as a new turn, or behind the queue.
func (r *threadRunner) answerAsync(c *command) result {
	m := r.m
	q, err := m.question(c.ctx, r.id, c.req)
	if err != nil {
		return result{err: err}
	}
	var shown bool
	if err := m.db.QueryRowContext(c.ctx, `SELECT EXISTS(SELECT 1 FROM thread_messages WHERE id = ? AND thread_id = ?)`, q.MessageID, r.id).Scan(&shown); err != nil {
		return result{err: err}
	}
	if !shown || q.State == questionCancelled {
		return result{err: ErrRequestNotPending}
	}
	if !validAnswers(q.Questions, c.answers) {
		return result{err: apperr.New(apperr.Invalid, "answer every question")}
	}
	if q.State != questionOpen && q.State != questionFailed {
		if slices.EqualFunc(q.Answers, c.answers, slices.Equal) {
			return result{}
		}
		return result{err: errAnswered}
	}
	t, err := m.local(c.ctx, r.id)
	if err != nil {
		return result{err: err}
	}
	q.Answers, q.ErrorCode = c.answers, ""
	receiver, direct := r.session.(harness.AsyncAnswerReceiver)
	if direct && r.state == stateRunning && q.RunID == r.runID && q.Provider == t.Provider {
		q.State, q.DeliveryID, q.QueuedRunID = questionDispatching, newRunID(), ""
		if err := updateQuestion(c.ctx, m.db, &q); err != nil {
			return result{err: err}
		}
		m.save(c.ctx, q.card())
		m.syncPendingQuestions(c.ctx, r.id)
		answer := harness.AsyncAnswer{DeliveryID: q.DeliveryID, Native: q.Source == "native", SourceItemID: q.SourceItemID,
			ProviderTurnID: q.ProviderTurnID, Questions: q.answered(), Text: q.text()}
		r.deliveries[q.DeliveryID] = r.interrupts
		thread, id := r.id, q.ID
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), time.Hour)
			defer cancel()
			status := receiver.DeliverAsyncAnswer(ctx, answer)
			m.do(thread, &command{kind: cmdDelivered, ctx: context.Background(), req: id, run: answer.DeliveryID, delivery: status})
		}()
		return result{}
	}
	return r.sendAnswer(c.ctx, q)
}

// sendAnswer carries an answer as a turn of its own: now when the thread is
// free, else behind what already waits.
func (r *threadRunner) sendAnswer(ctx context.Context, q asyncQuestion) result {
	entry := Queued{RunID: newRunID(), Text: q.text(), Question: q.ID}
	q.State, q.DeliveryID, q.QueuedRunID = questionQueued, "", entry.RunID
	r.queue = append(r.queue, entry)
	err := r.m.saveQueue(r.id, r.queue, func(tx *sql.Tx) error { return updateQuestion(ctx, tx, &q) })
	if err != nil {
		r.queue = r.queue[:len(r.queue)-1]
		return result{err: err}
	}
	r.m.save(ctx, q.card())
	r.m.syncPendingQuestions(ctx, r.id)
	r.persist()
	if r.state == stateIdle && len(r.queue) == 1 {
		if next, ok := r.take(entry.RunID); ok {
			return r.begin(ctx, next, false)
		}
	}
	return result{}
}

// delivered applies the outcome of a delivery into a running turn.
func (r *threadRunner) delivered(c *command) result {
	q, err := r.m.question(c.ctx, r.id, c.req)
	interrupts, known := r.deliveries[c.run]
	delete(r.deliveries, c.run)
	if err != nil || q.State != questionDispatching || q.DeliveryID != c.run {
		return result{err: err}
	}
	switch c.delivery {
	case harness.DeliveryAdmitted:
		r.m.setQuestion(c.ctx, &q, questionDelivered, "")
	case harness.DeliveryRejected:
		r.m.setQuestion(c.ctx, &q, questionFailed, "rejected")
	case harness.DeliveryNotAdmitted:
		// The user stopped the agent meanwhile: nothing resumes on its own.
		if !known || interrupts != r.interrupts {
			r.m.setQuestion(c.ctx, &q, questionFailed, "interrupted")
			break
		}
		return r.sendAnswer(c.ctx, q)
	default:
		r.m.setQuestion(c.ctx, &q, questionUncertain, "")
	}
	return result{}
}

// settleStarted records what became of an answer that started a turn.
func (r *threadRunner) settleStarted(c *command) result {
	q, err := r.m.question(c.ctx, r.id, c.req)
	if err != nil || q.State != questionDispatching || q.QueuedRunID != c.run {
		return result{err: err}
	}
	r.m.setQuestion(c.ctx, &q, c.text, c.code)
	return result{}
}

// reconcile applies what the history of a harness says about one of its own
// questions, without sending anything. It returns the id when Dory knows it.
func (r *threadRunner) reconcile(c *command) result {
	known, err := r.m.questionsWhere(c.ctx, `thread_id = ? AND source = 'native' AND source_item_id = ?`, r.id, c.ask.SourceItemID)
	if err != nil || len(known) == 0 {
		return result{err: err}
	}
	q := known[0]
	if (q.State == questionOpen || q.State == questionFailed || q.State == questionUncertain) && validAnswers(q.Questions, c.ask.Answers) {
		q.Answers = c.ask.Answers
		r.m.setQuestion(c.ctx, &q, questionDelivered, "")
	}
	return result{req: q.ID}
}

// questionOutcome moves the question a queue entry answers.
func (m *Manager) questionOutcome(thread, id, state, code string) {
	if id == "" {
		return
	}
	ctx := context.Background()
	q, err := m.question(ctx, thread, id)
	if err != nil {
		if !errors.Is(err, ErrRequestNotPending) {
			log.Printf("runtime: question %s: %v", id, err)
		}
		return
	}
	m.setQuestion(ctx, &q, state, code)
}

// dropRewound cancels the questions whose card a rewind removed.
func (r *threadRunner) dropRewound(c *command) result {
	gone, err := r.m.questionsWhere(c.ctx, `thread_id = ? AND state <> ? AND message_id NOT IN (SELECT id FROM thread_messages WHERE thread_id = ?)`,
		r.id, questionCancelled, r.id)
	if err != nil {
		return result{err: err}
	}
	if len(gone) == 0 {
		return result{}
	}
	var ids []string
	for _, q := range gone {
		ids = append(ids, q.ID)
	}
	rest := slices.DeleteFunc(slices.Clone(r.queue), func(x Queued) bool { return slices.Contains(ids, x.Question) })
	if err := r.cancelAnswers(rest, false, ids...); err != nil {
		return result{err: err}
	}
	r.queue = rest
	r.persist()
	return result{}
}

// recoverQuestions settles the answers that were travelling when the node
// stopped. Nothing is sent again.
func (m *Manager) recoverQuestions(ctx context.Context) error {
	qs, err := m.questionsWhere(ctx, `state IN (?, ?)`, questionDispatching, questionQueued)
	if err != nil {
		return err
	}
	for _, q := range qs {
		var queued, answered bool
		if err := m.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM thread_queue WHERE thread_id = ? AND question_id = ?),
			EXISTS(SELECT 1 FROM thread_messages WHERE thread_id = ? AND run_id = ? AND role IN ('assistant', 'reasoning', 'tool', 'plan'))`,
			q.ThreadID, q.ID, q.ThreadID, q.QueuedRunID).Scan(&queued, &answered); err != nil {
			return err
		}
		switch {
		case queued:
			m.setQuestion(ctx, &q, questionQueued, "")
		// Only something the model wrote proves it got the answer.
		case answered && q.QueuedRunID != "":
			m.setQuestion(ctx, &q, questionDelivered, "")
		default:
			m.setQuestion(ctx, &q, questionUncertain, "")
		}
	}
	return nil
}

// exportQuestions reads the raw rows of a thread, to move it to another node.
func (m *Manager) exportQuestions(ctx context.Context, thread string) ([]map[string]any, error) {
	rows, err := m.db.QueryContext(ctx, `SELECT `+questionColumns+`, updated_at FROM thread_questions WHERE thread_id = ?`, thread)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	columns, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	var out []map[string]any
	for rows.Next() {
		values := make([]string, len(columns))
		refs := make([]any, len(columns))
		for i := range values {
			refs[i] = &values[i]
		}
		if err := rows.Scan(refs...); err != nil {
			return nil, err
		}
		row := map[string]any{}
		for i, name := range columns {
			row[name] = values[i]
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

func importQuestions(ctx context.Context, tx *sql.Tx, thread string, in []map[string]any) error {
	columns := strings.Split(questionColumns+", updated_at", ", ")
	stmt := `INSERT INTO thread_questions(` + strings.Join(columns, ", ") + `) VALUES (?` + strings.Repeat(", ?", len(columns)-1) + `)`
	for _, row := range in {
		args := make([]any, len(columns))
		for i, name := range columns {
			args[i] = row[name]
		}
		args[1] = thread
		if _, err := tx.ExecContext(ctx, stmt, args...); err != nil {
			return err
		}
	}
	return nil
}
