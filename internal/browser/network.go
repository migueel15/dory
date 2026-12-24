package browser

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"time"
)

const maxPendingNetwork = 500

// ConsoleEntry is one console message, exception or failed network request.
type ConsoleEntry struct {
	Time   time.Time `json:"-"`
	Level  string    `json:"level"`
	Text   string    `json:"text"`
	URL    string    `json:"url,omitempty"`
	Status int       `json:"status,omitempty"`
	Method string    `json:"method,omitempty"`
}

// MarshalJSON writes the time with milliseconds and omits empty fields.
func (e ConsoleEntry) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		Time   string `json:"time"`
		Level  string `json:"level"`
		Text   string `json:"text"`
		URL    string `json:"url,omitempty"`
		Status int    `json:"status,omitempty"`
		Method string `json:"method,omitempty"`
	}{
		Time:   e.Time.UTC().Format("2006-01-02T15:04:05.000Z07:00"),
		Level:  e.Level,
		Text:   e.Text,
		URL:    e.URL,
		Status: e.Status,
		Method: e.Method,
	})
}

type networkRequest struct {
	Method   string
	URL      string
	Time     time.Time
	seq      uint64
	reported bool
}

// networkEvent records request metadata and failed network responses without
// calling CDP from the connection reader.
func (m *Manager) networkEvent(p *page, method string, params json.RawMessage) {
	m.mu.Lock()
	defer m.mu.Unlock()
	switch method {
	case "Network.requestWillBeSent":
		var ev struct {
			RequestID string `json:"requestId"`
			Request   struct {
				URL    string `json:"url"`
				Method string `json:"method"`
			} `json:"request"`
			WallTime float64 `json:"wallTime"`
		}
		if json.Unmarshal(params, &ev) != nil || ev.RequestID == "" {
			return
		}
		method := ev.Request.Method
		if method == "" {
			method = "GET"
		}
		at := time.Now().UTC()
		if ev.WallTime > 0 {
			sec := int64(ev.WallTime)
			nsec := int64((ev.WallTime - float64(sec)) * 1e9)
			at = time.Unix(sec, nsec).UTC()
		}
		if p.pending == nil {
			p.pending = map[string]networkRequest{}
		}
		p.netSeq++
		p.pending[ev.RequestID] = networkRequest{
			Method: method,
			URL:    sanitizeURL(ev.Request.URL),
			Time:   at,
			seq:    p.netSeq,
		}
		for len(p.pending) > maxPendingNetwork {
			oldest := ""
			var oldestSeq uint64
			for id, req := range p.pending {
				if oldest == "" || req.seq < oldestSeq {
					oldest, oldestSeq = id, req.seq
				}
			}
			delete(p.pending, oldest)
		}
	case "Network.responseReceived":
		var ev struct {
			RequestID string `json:"requestId"`
			Response  struct {
				Status int `json:"status"`
			} `json:"response"`
		}
		if json.Unmarshal(params, &ev) != nil {
			return
		}
		req, ok := p.pending[ev.RequestID]
		if !ok || ev.Response.Status < 400 || req.reported {
			return
		}
		req.reported = true
		p.pending[ev.RequestID] = req
		p.appendConsole(ConsoleEntry{
			Time:   req.Time,
			Level:  "network",
			Text:   fmt.Sprintf("%s %s %d", req.Method, req.URL, ev.Response.Status),
			URL:    req.URL,
			Status: ev.Response.Status,
			Method: req.Method,
		})
	case "Network.loadingFailed":
		var ev struct {
			RequestID string `json:"requestId"`
			Canceled  bool   `json:"canceled"`
			ErrorText string `json:"errorText"`
		}
		if json.Unmarshal(params, &ev) != nil {
			return
		}
		req, ok := p.pending[ev.RequestID]
		delete(p.pending, ev.RequestID)
		if !ok || ev.Canceled || req.reported {
			return
		}
		text := strings.TrimSpace(req.Method + " " + req.URL + " " + ev.ErrorText)
		p.appendConsole(ConsoleEntry{
			Time:   req.Time,
			Level:  "network",
			Text:   text,
			URL:    req.URL,
			Method: req.Method,
		})
	case "Network.loadingFinished":
		var ev struct {
			RequestID string `json:"requestId"`
		}
		if json.Unmarshal(params, &ev) == nil {
			delete(p.pending, ev.RequestID)
		}
	}
}

// sanitizeURL drops query values, credentials and fragments; data URLs keep
// only their media type.
func sanitizeURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if strings.HasPrefix(strings.ToLower(raw), "data:") {
		rest := raw[len("data:"):]
		if end := strings.IndexAny(rest, ",;"); end >= 0 {
			return "data:" + rest[:end]
		}
		return raw
	}
	u, err := url.Parse(raw)
	if err != nil {
		if i := strings.IndexByte(raw, '#'); i >= 0 {
			raw = raw[:i]
		}
		if i := strings.IndexByte(raw, '?'); i >= 0 {
			return raw[:i] + "?" + emptyQueryValues(raw[i+1:])
		}
		return raw
	}
	u.User = nil
	u.Fragment = ""
	u.RawFragment = ""
	if u.RawQuery != "" {
		u.RawQuery = emptyQueryValues(u.RawQuery)
	}
	return u.String()
}

func emptyQueryValues(query string) string {
	parts := strings.Split(query, "&")
	for i, part := range parts {
		if eq := strings.IndexByte(part, '='); eq >= 0 {
			parts[i] = part[:eq] + "="
		}
	}
	return strings.Join(parts, "&")
}
