//go:build !dorydev

package web

import "net/http"

func devProxyHandler() (http.Handler, bool) {
	return nil, false
}
