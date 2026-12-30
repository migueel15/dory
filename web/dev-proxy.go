//go:build dorydev

package web

import (
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strconv"
)

const devProxyWaitingHTML = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="1">
<title>Dory Dev — arrancando</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#111;color:#eee}</style>
</head>
<body>
<p>Esperando a que Vite termine de arrancar…</p>
<script>setTimeout(()=>location.reload(),1000)</script>
</body>
</html>
`

func parseDevProxyURL(raw string) (*url.URL, bool) {
	if raw == "" {
		return nil, false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" || u.User != nil {
		return nil, false
	}
	if u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return nil, false
	}
	host, portStr, err := net.SplitHostPort(u.Host)
	if err != nil || host != "127.0.0.1" {
		return nil, false
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port < 1 || port > 65535 {
		return nil, false
	}
	return u, true
}

func devProxyHandler() (http.Handler, bool) {
	target, ok := parseDevProxyURL(os.Getenv("DORY_WEB_PROXY"))
	if !ok {
		return nil, false
	}
	proxy := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			// Preserve the browser's Host so Vite and same-origin checks see the real origin.
			pr.Out.Host = pr.In.Host
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusBadGateway)
			if r.Method != http.MethodHead {
				_, _ = w.Write([]byte(devProxyWaitingHTML))
			}
		},
	}
	return proxy, true
}
