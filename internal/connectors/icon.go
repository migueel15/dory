package connectors

import (
	"net/url"
	"regexp"
)

var inlineImage = regexp.MustCompile(`^data:image/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$`)

// IconSource permits small inline images and public HTTPS references without
// embedded credentials or query tokens. The node never fetches the image.
func IconSource(raw string) string {
	if len(raw) > 128*1024 {
		return ""
	}
	if inlineImage.MatchString(raw) {
		return raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || IsLoopback(raw) {
		return ""
	}
	return raw
}
