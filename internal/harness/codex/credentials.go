package codex

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/harness/kit"
)

type codexAuth struct {
	Tokens struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
		Account string `json:"account_id"`
	} `json:"tokens"`
}

func (c Codex) authPath() string {
	return kit.CredentialsPath(c.Home, c.ConfigEnv(), ".codex", "auth.json")
}

// signedAccount is the account Codex is signed in to. An open process keeps
// the one it started with, so a change calls for a new process.
func (c Codex) signedAccount() string {
	var auth codexAuth
	kit.ReadJSON(c.authPath(), &auth)
	return auth.Tokens.Account
}

// renew renews an expired token before other processes of the account start.
func (c Codex) renew(ctx context.Context) {
	path := c.authPath()
	kit.RenewOnce(ctx, path, func() bool { return tokenExpired(path, time.Now()) }, func(ctx context.Context) {
		// Reading the rate limits needs a valid token, so Codex renews it.
		_, _ = c.readUsageReport(ctx)
	})
}

func tokenExpired(path string, now time.Time) bool {
	var auth codexAuth
	if !kit.ReadJSON(path, &auth) || auth.Tokens.Refresh == "" {
		return false
	}
	parts := strings.Split(auth.Tokens.Access, ".")
	if len(parts) != 3 {
		return false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	var claims struct {
		Exp int64 `json:"exp"`
	}
	if err != nil || json.Unmarshal(raw, &claims) != nil || claims.Exp == 0 {
		return false
	}
	return !now.Add(kit.RenewMargin).Before(time.Unix(claims.Exp, 0))
}
