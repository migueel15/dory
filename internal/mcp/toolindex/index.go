// Package toolindex provides an immutable, in-memory index of MCP tools with
// visibility rules and dependency-free lexical search. It has no dependencies
// outside the Go standard library so it can be reused by any tool source.
package toolindex

import (
	"encoding/json"
	"math"
	"sort"
	"strings"
	"unicode"
)

// Mode is the conversation mode an entry can be exposed in.
type Mode string

const (
	ModeCode    Mode = "code"
	ModeChat    Mode = "chat"
	ModeCaptain Mode = "captain"
)

// Scope is a bitmask of the modes an entry is available in.
type Scope uint8

const (
	ScopeCode Scope = 1 << iota
	ScopeChat
	ScopeCaptain
	ScopeAll = ScopeCode | ScopeChat
)

// Allows reports whether the scope grants access to the given mode. An empty
// mode is treated as ModeCode, and a zero scope allows nothing.
func (s Scope) Allows(m Mode) bool {
	if m == "" {
		m = ModeCode
	}
	switch m {
	case ModeCode:
		return s&ScopeCode != 0
	case ModeChat:
		return s&ScopeChat != 0
	case ModeCaptain:
		return s&ScopeCaptain != 0
	default:
		return false
	}
}

// Entry describes a single tool exposed by a source.
type Entry struct {
	Name        string
	Source      string // "dory" (later, a connector id from #439)
	Group       string // "tasks", "browser", etc.
	Description string
	InputSchema json.RawMessage
	Scopes      Scope
	Core        bool // always loaded in deferred mode
}

// Filter narrows the entries returned by the index. Allow is optional; when set,
// an entry is only visible if it returns true.
type Filter struct {
	Mode  Mode
	Allow func(Entry) bool
}

// Hit is a search result with its relevance score.
type Hit struct {
	Entry
	Score float64
}

// GroupInfo summarizes the visible entries of a source/group pair.
type GroupInfo struct {
	Source string
	Group  string
	Count  int
}

type entryDoc struct {
	entry      Entry
	nameLower  string
	nameTokens []string
	groupLower string
	groupToken []string
	propTokens map[string]struct{}
	descTF     map[string]int
	descLen    int
}

// Index is an immutable collection of entries, safe for concurrent reads.
type Index struct {
	docs       []entryDoc
	descDF     map[string]int
	avgDescLen float64
}

// New builds an index from entries. The slice and its schemas are copied so the
// caller cannot mutate the index afterwards.
func New(entries []Entry) *Index {
	ix := &Index{
		docs:   make([]entryDoc, 0, len(entries)),
		descDF: make(map[string]int),
	}
	totalDesc := 0
	for _, e := range entries {
		e.InputSchema = cloneRaw(e.InputSchema)
		doc := entryDoc{
			entry:      e,
			nameLower:  strings.ToLower(e.Name),
			nameTokens: tokenize(e.Name),
			groupLower: strings.ToLower(e.Group),
			groupToken: tokenize(e.Group),
			propTokens: schemaPropertyTokens(e.InputSchema),
			descTF:     make(map[string]int),
		}
		descTokens := tokenize(e.Description)
		doc.descLen = len(descTokens)
		totalDesc += doc.descLen
		for _, t := range descTokens {
			doc.descTF[t]++
		}
		for t := range doc.descTF {
			ix.descDF[t]++
		}
		ix.docs = append(ix.docs, doc)
	}
	if n := len(ix.docs); n > 0 {
		ix.avgDescLen = float64(totalDesc) / float64(n)
	}
	return ix
}

// Visible returns the entries allowed by the filter, in index order.
func (ix *Index) Visible(f Filter) []Entry {
	var out []Entry
	for i := range ix.docs {
		if ix.visible(ix.docs[i].entry, f) {
			out = append(out, cloneEntry(ix.docs[i].entry))
		}
	}
	return out
}

// Lookup returns the entry with the exact name if it is visible.
func (ix *Index) Lookup(name string, f Filter) (Entry, bool) {
	for i := range ix.docs {
		if ix.docs[i].entry.Name == name && ix.visible(ix.docs[i].entry, f) {
			return cloneEntry(ix.docs[i].entry), true
		}
	}
	return Entry{}, false
}

// Search returns the visible entries matching query, ordered by descending score
// and then by name. A query starting with "select:" returns exactly the listed
// visible tool names, in the order requested. A limit greater than zero truncates
// the result.
func (ix *Index) Search(query string, f Filter, limit int) []Hit {
	query = strings.TrimSpace(query)
	if query == "" {
		return nil
	}
	var hits []Hit
	if strings.HasPrefix(query, "select:") {
		hits = ix.selectHits(strings.TrimPrefix(query, "select:"), f)
	} else {
		hits = ix.lexicalHits(query, f)
	}
	if limit > 0 && len(hits) > limit {
		hits = hits[:limit]
	}
	return hits
}

func (ix *Index) selectHits(list string, f Filter) []Hit {
	if strings.TrimSpace(list) == "" {
		return nil
	}
	seen := make(map[string]struct{})
	var hits []Hit
	for _, raw := range strings.Split(list, ",") {
		name := strings.TrimSpace(raw)
		if name == "" {
			continue
		}
		if _, dup := seen[name]; dup {
			continue
		}
		seen[name] = struct{}{}
		if e, ok := ix.Lookup(name, f); ok {
			hits = append(hits, Hit{Entry: e, Score: 1})
		}
	}
	return hits
}

func (ix *Index) lexicalHits(query string, f Filter) []Hit {
	queryLower := strings.ToLower(query)
	queryTokens := dedupe(tokenize(query))
	if len(queryTokens) == 0 {
		return nil
	}

	var hits []Hit
	for i := range ix.docs {
		doc := &ix.docs[i]
		if !ix.visible(doc.entry, f) {
			continue
		}
		score := ix.score(doc, queryLower, queryTokens)
		if score > 0 {
			hits = append(hits, Hit{Entry: cloneEntry(doc.entry), Score: score})
		}
	}
	sort.SliceStable(hits, func(i, j int) bool {
		if hits[i].Score != hits[j].Score {
			return hits[i].Score > hits[j].Score
		}
		return hits[i].Name < hits[j].Name
	})
	return hits
}

func (ix *Index) score(doc *entryDoc, queryLower string, queryTokens []string) float64 {
	var score float64

	// Whole-name and whole-group matches weigh the most.
	if doc.nameLower == queryLower {
		score += 1000
	} else if strings.HasPrefix(doc.nameLower, queryLower) {
		score += 500
	}
	if doc.groupLower != "" && doc.groupLower == queryLower {
		score += 300
	} else if doc.groupLower != "" && strings.HasPrefix(doc.groupLower, queryLower) {
		score += 150
	}

	for _, term := range queryTokens {
		score += tokenMatches(term, doc.nameTokens, 40, 20)
		score += tokenMatches(term, doc.groupToken, 15, 8)
		if _, ok := doc.propTokens[term]; ok {
			score += 10
		} else {
			for prop := range doc.propTokens {
				if strings.HasPrefix(prop, term) {
					score += 4
					break
				}
			}
		}
	}
	score += ix.bm25(doc, queryTokens)
	return score
}

// tokenMatches scores a query term against a token list: exact token matches are
// worth more than prefix matches.
func tokenMatches(term string, tokens []string, exact, prefix float64) float64 {
	var score float64
	for _, t := range tokens {
		if t == term {
			score += exact
			break
		}
	}
	if score == 0 {
		for _, t := range tokens {
			if strings.HasPrefix(t, term) {
				score += prefix
				break
			}
		}
	}
	return score
}

const (
	bm25K1 = 1.2
	bm25B  = 0.75
)

// bm25 scores the query terms against an entry description.
func (ix *Index) bm25(doc *entryDoc, queryTokens []string) float64 {
	if doc.descLen == 0 || len(ix.docs) == 0 {
		return 0
	}
	n := float64(len(ix.docs))
	avg := ix.avgDescLen
	if avg == 0 {
		avg = 1
	}
	var score float64
	for _, term := range queryTokens {
		tf := float64(doc.descTF[term])
		if tf == 0 {
			continue
		}
		df := float64(ix.descDF[term])
		idf := math.Log(1 + (n-df+0.5)/(df+0.5))
		denom := tf + bm25K1*(1-bm25B+bm25B*float64(doc.descLen)/avg)
		score += idf * tf * (bm25K1 + 1) / denom
	}
	return score
}

// Groups returns a deterministic summary of the visible entries, ordered by
// source and then group.
func (ix *Index) Groups(f Filter) []GroupInfo {
	type key struct{ source, group string }
	counts := make(map[key]int)
	var order []key
	for i := range ix.docs {
		e := ix.docs[i].entry
		if !ix.visible(e, f) {
			continue
		}
		k := key{e.Source, e.Group}
		if _, ok := counts[k]; !ok {
			order = append(order, k)
		}
		counts[k]++
	}
	sort.Slice(order, func(i, j int) bool {
		if order[i].source != order[j].source {
			return order[i].source < order[j].source
		}
		return order[i].group < order[j].group
	})
	out := make([]GroupInfo, 0, len(order))
	for _, k := range order {
		out = append(out, GroupInfo{Source: k.source, Group: k.group, Count: counts[k]})
	}
	return out
}

func (ix *Index) visible(e Entry, f Filter) bool {
	if !e.Scopes.Allows(f.Mode) {
		return false
	}
	if f.Allow != nil && !f.Allow(e) {
		return false
	}
	return true
}

// EstimateBytes approximates the context size of entries as the JSON bytes of
// their name, description and schema.
func EstimateBytes(entries []Entry) int {
	type minimal struct {
		Name        string          `json:"name"`
		Description string          `json:"description,omitempty"`
		InputSchema json.RawMessage `json:"inputSchema,omitempty"`
	}
	payload := make([]minimal, 0, len(entries))
	for _, e := range entries {
		payload = append(payload, minimal{
			Name:        e.Name,
			Description: e.Description,
			InputSchema: e.InputSchema,
		})
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return 0
	}
	return len(data)
}

// EstimateTokens approximates the context cost of entries as the JSON size of
// their name, description and schema divided by four.
func EstimateTokens(entries []Entry) int {
	return EstimateBytes(entries) / 4
}

func cloneRaw(raw json.RawMessage) json.RawMessage {
	if raw == nil {
		return nil
	}
	cloned := make(json.RawMessage, len(raw))
	copy(cloned, raw)
	return cloned
}

func cloneEntry(e Entry) Entry {
	e.InputSchema = cloneRaw(e.InputSchema)
	return e
}

// tokenize lowercases s and splits it on any non letter or digit rune.
func tokenize(s string) []string {
	s = strings.ToLower(s)
	var tokens []string
	var b strings.Builder
	flush := func() {
		if b.Len() > 0 {
			tokens = append(tokens, b.String())
			b.Reset()
		}
	}
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
			continue
		}
		flush()
	}
	flush()
	return tokens
}

func dedupe(tokens []string) []string {
	seen := make(map[string]struct{}, len(tokens))
	out := make([]string, 0, len(tokens))
	for _, t := range tokens {
		if _, ok := seen[t]; ok {
			continue
		}
		seen[t] = struct{}{}
		out = append(out, t)
	}
	return out
}

// schemaPropertyTokens returns the top-level object property names of a JSON
// schema, tokenized.
func schemaPropertyTokens(raw json.RawMessage) map[string]struct{} {
	props := make(map[string]struct{})
	if len(raw) == 0 {
		return props
	}
	var schema struct {
		Properties map[string]json.RawMessage `json:"properties"`
	}
	if err := json.Unmarshal(raw, &schema); err != nil {
		return props
	}
	for name := range schema.Properties {
		for _, t := range tokenize(name) {
			props[t] = struct{}{}
		}
	}
	return props
}

// ToolSourceStats is the size of the tools of one source in each exposure.
type ToolSourceStats struct {
	Total          int `json:"total"`
	FullBytes      int `json:"full_bytes"`
	FullTokens     int `json:"full_tokens"`
	DeferredBytes  int `json:"deferred_bytes"`
	DeferredTokens int `json:"deferred_tokens"`
}

// ToolStats is the token cost of the full and deferred exposures, broken down
// between Dory's native tools and connector tools.
type ToolStats struct {
	Total          int             `json:"total"`
	Core           int             `json:"core"`
	FullTokens     int             `json:"full_tokens"`
	DeferredTokens int             `json:"deferred_tokens"`
	Native         ToolSourceStats `json:"native"`
	Connectors     ToolSourceStats `json:"connectors"`
}
