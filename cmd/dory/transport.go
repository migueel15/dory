package main

import (
	"net/http"
	"time"
)

// checkConnections makes t drop HTTP/2 connections that died without closing
// (a NAT or network change). Otherwise Go keeps sending requests to them and
// each one waits until its own timeout, for minutes.
func checkConnections(t *http.Transport, idle, answer time.Duration) {
	t.HTTP2 = &http.HTTP2Config{SendPingTimeout: idle, PingTimeout: answer}
}
