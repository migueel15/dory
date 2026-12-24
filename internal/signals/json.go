package signals

import "encoding/json"

type rawJSON = json.RawMessage

// list decodes {"total_count": n, "<name>": [...]}.
func list[T any](name string) func([]byte) ([]T, int, error) {
	return func(raw []byte) ([]T, int, error) {
		var page map[string]json.RawMessage
		if err := json.Unmarshal(raw, &page); err != nil {
			return nil, 0, err
		}
		var items []T
		var total int
		if v, ok := page["total_count"]; ok {
			if err := json.Unmarshal(v, &total); err != nil {
				return nil, 0, err
			}
		}
		if v, ok := page[name]; ok {
			if err := json.Unmarshal(v, &items); err != nil {
				return nil, 0, err
			}
		}
		return items, total, nil
	}
}
