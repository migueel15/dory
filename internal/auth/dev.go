//go:build dorydev

package auth

import (
	"net"
	"net/http"

	"github.com/migueel15/dory/internal/config"
)

// Vite preserves the browser Host. Check it as well as the socket addresses
// so a hostname resolving to loopback cannot grant access.
func localDevelopment(r *http.Request, cfg config.Config) bool {
	// An isolated node has its port for phones open, but that listener is TLS:
	// only the plain loopback one gives this identity.
	if cfg.MeshPort != 0 && !cfg.Isolated || r.TLS != nil || cfg.PublicOrigin != "" || !loopback(r) || !sameOrigin(r, cfg) {
		return false
	}
	for _, key := range []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Real-IP"} {
		if r.Header.Get(key) != "" {
			return false
		}
	}
	listen, _, err := net.SplitHostPort(cfg.Listen)
	if err != nil || !net.ParseIP(listen).IsLoopback() {
		return false
	}
	host, _, err := net.SplitHostPort(r.Host)
	return err == nil && (host == "localhost" || net.ParseIP(host).IsLoopback())
}
