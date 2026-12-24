package devnode

import (
	"bufio"
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed scenarios/*.jsonl
var scenarioFiles embed.FS

var replayScenarioOrder = []string{
	"general", "plan", "permiso", "pregunta", "comandos", "error", "turnos", "larga", "titulo",
}

var replayScenarioNames = map[string]string{
	"general":  "Muestra general",
	"plan":     "Plan",
	"permiso":  "Permiso",
	"pregunta": "Pregunta",
	"comandos": "Comandos",
	"error":    "Error",
	"turnos":   "Turnos",
	"larga":    "Respuesta larga",
	"titulo":   "Título",
}

type replayAction struct {
	DelayMS int             `json:"delay_ms,omitempty"`
	Update  json.RawMessage `json:"update,omitempty"`
	Request *replayRequest  `json:"request,omitempty"`
	Error   string          `json:"error,omitempty"`
	Turn    int             `json:"turn,omitempty"`
}

type replayRequest struct {
	Method string          `json:"method"`
	Params json.RawMessage `json:"params,omitempty"`
}

type replayScenario struct {
	Turns [][]replayAction
}

func parseScenario(name string, data []byte) (replayScenario, error) {
	var turns [][]replayAction
	seenTurns := map[int]bool{}
	current := 1
	scan := bufio.NewScanner(bytes.NewReader(data))
	scan.Buffer(make([]byte, 64<<10), 4<<20)
	line := 0
	for scan.Scan() {
		line++
		raw := bytes.TrimSpace(scan.Bytes())
		if len(raw) == 0 {
			continue
		}
		var action replayAction
		if err := json.Unmarshal(raw, &action); err != nil {
			return replayScenario{}, fmt.Errorf("%s:%d: %w", name, line, err)
		}
		if action.Turn > 0 {
			if action.DelayMS != 0 || len(action.Update) > 0 || action.Request != nil || action.Error != "" {
				return replayScenario{}, fmt.Errorf("%s:%d: turn marker with other action", name, line)
			}
			if seenTurns[action.Turn] {
				return replayScenario{}, fmt.Errorf("%s:%d: repeated turn %d", name, line, action.Turn)
			}
			seenTurns[action.Turn] = true
			current = action.Turn
			for len(turns) < current {
				turns = append(turns, nil)
			}
			continue
		}
		kinds := 0
		if len(action.Update) > 0 {
			kinds++
		}
		if action.Request != nil {
			kinds++
			if action.Request.Method == "" {
				return replayScenario{}, fmt.Errorf("%s:%d: request without method", name, line)
			}
		}
		if action.Error != "" {
			kinds++
		}
		if kinds != 1 {
			return replayScenario{}, fmt.Errorf("%s:%d: action needs exactly one of update, request or error", name, line)
		}
		if action.DelayMS < 0 {
			return replayScenario{}, fmt.Errorf("%s:%d: negative delay", name, line)
		}
		for len(turns) < current {
			turns = append(turns, nil)
		}
		turns[current-1] = append(turns[current-1], action)
	}
	if err := scan.Err(); err != nil {
		return replayScenario{}, fmt.Errorf("%s: %w", name, err)
	}
	if len(turns) == 0 {
		return replayScenario{}, fmt.Errorf("%s: empty scenario", name)
	}
	for i, actions := range turns {
		if len(actions) == 0 {
			return replayScenario{}, fmt.Errorf("%s: turn %d is empty", name, i+1)
		}
	}
	return replayScenario{Turns: turns}, nil
}

var (
	replayOnce    sync.Once
	replayCatalog map[string]replayScenario
	replayLoadErr error
)

func loadReplayScenarios() (map[string]replayScenario, error) {
	replayOnce.Do(func() {
		replayCatalog = map[string]replayScenario{}
		for _, name := range replayScenarioOrder {
			data, err := scenarioFiles.ReadFile(path.Join("scenarios", name+".jsonl"))
			if err != nil {
				replayLoadErr = err
				return
			}
			scenario, err := parseScenario(name, data)
			if err != nil {
				replayLoadErr = err
				return
			}
			replayCatalog[name] = scenario
		}
	})
	return replayCatalog, replayLoadErr
}

type replayFrame struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Result json.RawMessage `json:"result"`
	Error  json.RawMessage `json:"error"`
}

type replaySession struct {
	id       string
	scenario string
	prompts  int
	cancel   context.CancelFunc
}

type replayAgent struct {
	out       io.Writer
	scenarios map[string]replayScenario
	speed     float64

	mu          sync.Mutex
	sessions    map[string]*replaySession
	nextSession int
	nextRequest int
	pending     map[string]chan replayFrame
}

// RunReplayAgent speaks ACP over r and w, replaying the embedded scenarios.
func RunReplayAgent(r io.Reader, w io.Writer) error {
	scenarios, err := loadReplayScenarios()
	if err != nil {
		return err
	}
	a := &replayAgent{
		out:       w,
		scenarios: scenarios,
		speed:     replaySpeed(),
		sessions:  map[string]*replaySession{},
		pending:   map[string]chan replayFrame{},
	}
	scan := bufio.NewScanner(r)
	scan.Buffer(make([]byte, 64<<10), 32<<20)
	for scan.Scan() {
		raw := bytes.TrimSpace(scan.Bytes())
		if len(raw) == 0 {
			continue
		}
		var frame replayFrame
		if json.Unmarshal(raw, &frame) != nil {
			continue
		}
		a.handle(frame)
	}
	a.shutdown()
	return scan.Err()
}

func replaySpeed() float64 {
	raw := strings.TrimSpace(os.Getenv("DORY_REPLAY_SPEED"))
	if raw == "" {
		return 1
	}
	v, err := strconv.ParseFloat(raw, 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return 1
	}
	if v <= 0 {
		return 0
	}
	return v
}

func (a *replayAgent) send(v any) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	return json.NewEncoder(a.out).Encode(v)
}

func (a *replayAgent) reply(id json.RawMessage, result any) {
	_ = a.send(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
}

func (a *replayAgent) replyError(id json.RawMessage, code int, message string) {
	_ = a.send(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": message}})
}

func hasID(id json.RawMessage) bool {
	return len(id) > 0 && string(id) != "null"
}

func (a *replayAgent) handle(frame replayFrame) {
	if frame.Method == "" {
		if hasID(frame.ID) {
			a.deliver(frame)
		}
		return
	}
	id := frame.ID
	switch frame.Method {
	case "initialize":
		if hasID(id) {
			a.reply(id, map[string]any{
				"protocolVersion": 1,
				"agentInfo":       map[string]any{"name": "Reproducción (dev)", "version": "1"},
				"agentCapabilities": map[string]any{
					"loadSession": true,
				},
			})
		}
	case "session/new":
		a.newSession(id)
	case "session/load":
		a.loadSession(id, frame.Params)
	case "session/set_config_option":
		a.setConfigOption(id, frame.Params)
	case "session/prompt":
		a.prompt(id, frame.Params)
	case "session/cancel":
		var p struct {
			SessionID string `json:"sessionId"`
		}
		if json.Unmarshal(frame.Params, &p) == nil {
			a.cancelSession(p.SessionID)
		}
	case "session/close":
		a.closeSession(id, frame.Params)
	default:
		if hasID(id) {
			a.replyError(id, -32601, "Method not found: "+frame.Method)
		}
	}
}

func (a *replayAgent) configOptions(scenario string) []map[string]any {
	var options []map[string]any
	for _, name := range replayScenarioOrder {
		options = append(options, map[string]any{"value": name, "name": replayScenarioNames[name]})
	}
	return []map[string]any{{
		"id":           "model",
		"category":     "model",
		"type":         "select",
		"currentValue": scenario,
		"options":      options,
	}}
}

func (a *replayAgent) newSession(id json.RawMessage) {
	a.mu.Lock()
	a.nextSession++
	sid := fmt.Sprintf("replay-%d", a.nextSession)
	a.sessions[sid] = &replaySession{id: sid, scenario: "general"}
	a.mu.Unlock()
	if hasID(id) {
		a.reply(id, map[string]any{"sessionId": sid, "configOptions": a.configOptions("general")})
	}
}

func (a *replayAgent) loadSession(id json.RawMessage, raw json.RawMessage) {
	var p struct {
		SessionID string `json:"sessionId"`
	}
	_ = json.Unmarshal(raw, &p)
	a.mu.Lock()
	sid := p.SessionID
	session := a.sessions[sid]
	if sid == "" || session == nil {
		if sid == "" {
			a.nextSession++
			sid = fmt.Sprintf("replay-%d", a.nextSession)
		}
		session = &replaySession{id: sid, scenario: "general"}
		a.sessions[sid] = session
	}
	scenario := session.scenario
	a.mu.Unlock()
	if hasID(id) {
		a.reply(id, map[string]any{"sessionId": sid, "configOptions": a.configOptions(scenario)})
	}
}

func (a *replayAgent) setConfigOption(id json.RawMessage, raw json.RawMessage) {
	var p struct {
		SessionID string `json:"sessionId"`
		ConfigID  string `json:"configId"`
		Value     string `json:"value"`
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		if hasID(id) {
			a.replyError(id, -32602, "Invalid params")
		}
		return
	}
	if _, ok := a.scenarios[p.Value]; !ok {
		if hasID(id) {
			a.replyError(id, -32602, "Unknown scenario: "+p.Value)
		}
		return
	}
	a.mu.Lock()
	session := a.sessions[p.SessionID]
	if session == nil {
		a.mu.Unlock()
		if hasID(id) {
			a.replyError(id, -32000, "Unknown session")
		}
		return
	}
	if p.ConfigID == "" || p.ConfigID == "model" {
		if session.scenario != p.Value {
			session.scenario = p.Value
			session.prompts = 0
		}
	}
	scenario := session.scenario
	a.mu.Unlock()
	if hasID(id) {
		a.reply(id, map[string]any{"configOptions": a.configOptions(scenario)})
	}
}

func (a *replayAgent) prompt(id json.RawMessage, raw json.RawMessage) {
	var p struct {
		SessionID string `json:"sessionId"`
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		if hasID(id) {
			a.replyError(id, -32602, "Invalid params")
		}
		return
	}
	a.mu.Lock()
	session := a.sessions[p.SessionID]
	if session == nil {
		a.mu.Unlock()
		if hasID(id) {
			a.replyError(id, -32000, "Unknown session")
		}
		return
	}
	scenario, ok := a.scenarios[session.scenario]
	if !ok {
		a.mu.Unlock()
		if hasID(id) {
			a.replyError(id, -32000, "Unknown scenario: "+session.scenario)
		}
		return
	}
	turn := session.prompts
	session.prompts++
	if turn >= len(scenario.Turns) {
		turn = len(scenario.Turns) - 1
	}
	actions := scenario.Turns[turn]
	ctx, cancel := context.WithCancel(context.Background())
	session.cancel = cancel
	a.mu.Unlock()
	go a.play(session, id, actions, ctx, cancel)
}

func (a *replayAgent) play(session *replaySession, id json.RawMessage, actions []replayAction, ctx context.Context, cancel context.CancelFunc) {
	defer cancel()
	for _, action := range actions {
		if err := a.wait(ctx, action.DelayMS); err != nil {
			a.reply(id, map[string]any{"stopReason": "cancelled"})
			return
		}
		switch {
		case action.Error != "":
			if hasID(id) {
				a.replyError(id, -32000, action.Error)
			}
			return
		case action.Request != nil:
			if !a.sendRequest(ctx, session.id, action.Request) {
				a.reply(id, map[string]any{"stopReason": "cancelled"})
				return
			}
		case len(action.Update) > 0:
			if a.send(map[string]any{
				"jsonrpc": "2.0",
				"method":  "session/update",
				"params":  map[string]any{"sessionId": session.id, "update": action.Update},
			}) != nil {
				return
			}
		}
	}
	reason := "end_turn"
	if ctx.Err() != nil {
		reason = "cancelled"
	}
	if hasID(id) {
		a.reply(id, map[string]any{"stopReason": reason})
	}
}

func (a *replayAgent) wait(ctx context.Context, delayMS int) error {
	if delayMS <= 0 || a.speed == 0 {
		return ctx.Err()
	}
	delay := time.Duration(float64(delayMS) * float64(time.Millisecond) / a.speed)
	if delay <= 0 {
		return ctx.Err()
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-timer.C:
		return ctx.Err()
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (a *replayAgent) sendRequest(ctx context.Context, sessionID string, req *replayRequest) bool {
	a.mu.Lock()
	a.nextRequest++
	reqID := a.nextRequest
	key := strconv.Itoa(reqID)
	ch := make(chan replayFrame, 1)
	a.pending[key] = ch
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		delete(a.pending, key)
		a.mu.Unlock()
	}()

	params := map[string]any{}
	if len(req.Params) > 0 {
		dec := json.NewDecoder(bytes.NewReader(req.Params))
		dec.UseNumber()
		var decoded map[string]any
		if dec.Decode(&decoded) == nil {
			params = decoded
		}
	}
	switch req.Method {
	case "session/request_permission", "elicitation/create", "session/elicitation":
		if _, ok := params["sessionId"]; !ok {
			params["sessionId"] = sessionID
		}
	}
	if a.send(map[string]any{"jsonrpc": "2.0", "id": reqID, "method": req.Method, "params": params}) != nil {
		return false
	}
	select {
	case <-ch:
		return true
	case <-ctx.Done():
		return false
	}
}

func (a *replayAgent) deliver(frame replayFrame) {
	key := strings.TrimSpace(string(frame.ID))
	a.mu.Lock()
	ch := a.pending[key]
	a.mu.Unlock()
	if ch == nil {
		return
	}
	select {
	case ch <- frame:
	default:
	}
}

func (a *replayAgent) cancelSession(sessionID string) {
	a.mu.Lock()
	session := a.sessions[sessionID]
	var cancel context.CancelFunc
	if session != nil {
		cancel = session.cancel
	}
	a.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (a *replayAgent) closeSession(id json.RawMessage, raw json.RawMessage) {
	var p struct {
		SessionID string `json:"sessionId"`
	}
	_ = json.Unmarshal(raw, &p)
	a.mu.Lock()
	session := a.sessions[p.SessionID]
	if session != nil {
		delete(a.sessions, p.SessionID)
	}
	var cancel context.CancelFunc
	if session != nil {
		cancel = session.cancel
	}
	a.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	if hasID(id) {
		a.reply(id, map[string]any{})
	}
}

func (a *replayAgent) shutdown() {
	a.mu.Lock()
	var cancels []context.CancelFunc
	for _, session := range a.sessions {
		if session.cancel != nil {
			cancels = append(cancels, session.cancel)
		}
	}
	a.sessions = map[string]*replaySession{}
	a.mu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
}
