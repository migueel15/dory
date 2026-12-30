package cloudflare

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"regexp"
	"slices"
)

const (
	mainModule   = "worker.js"
	migrationTag = "v1"
)

var (
	scriptName    = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,62}$`)
	subdomainName = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
)

// Script describes the relay Worker. Module is the ES module source.
type Script struct {
	Name, Module, CompatibilityDate, ClassName string // binding RELAY, SQLite
	AdminHash, Version                         string // bindings ADMIN_HASH and VERSION
	Tags                                       []string
}

type remoteScript struct {
	ID           string   `json:"id"`
	Tags         []string `json:"tags"`
	MigrationTag string   `json:"migration_tag"`
}

func (r *remoteScript) hasAll(tags []string) bool {
	if len(tags) == 0 {
		return false
	}
	for _, t := range tags {
		if !slices.Contains(r.Tags, t) {
			return false
		}
	}
	return true
}

// find returns the named script, or nil when the account does not have it.
func (c *Client) find(ctx context.Context, account, name string) (*remoteScript, error) {
	var list []remoteScript
	if _, err := c.call(ctx, http.MethodGet, accountPath(account)+"/scripts", "", nil, &list); err != nil {
		return nil, err
	}
	for i := range list {
		if list[i].ID == name {
			return &list[i], nil
		}
	}
	return nil, nil
}

// Deploy creates or updates the Worker and returns its workers.dev URL. It can
// be repeated after a partial failure. It does not wait for propagation.
func (c *Client) Deploy(ctx context.Context, account string, s Script, step func(string)) (string, error) {
	if account == "" || !scriptName.MatchString(s.Name) || s.Module == "" || s.ClassName == "" || len(s.Tags) == 0 {
		return "", errors.New("cloudflare: incomplete or invalid script")
	}
	if step == nil {
		step = func(string) {}
	}

	step("check")
	existing, err := c.find(ctx, account, s.Name)
	if err != nil {
		return "", err
	}
	if existing != nil && !existing.hasAll(s.Tags) {
		return "", ErrNotOwned
	}
	migrate := existing == nil || existing.MigrationTag == ""

	step("upload")
	var subdomain string
	err = c.upload(ctx, account, s, migrate)
	if hasCode(err, codeSubdomainRequired) {
		step("subdomain")
		if subdomain, err = c.ensureSubdomain(ctx, account); err != nil {
			return "", err
		}
		step("upload")
		err = c.upload(ctx, account, s, migrate)
	}
	if err != nil {
		return "", err
	}

	if subdomain == "" {
		step("subdomain")
		if subdomain, err = c.ensureSubdomain(ctx, account); err != nil {
			return "", err
		}
	}

	step("publish")
	enable := map[string]bool{"enabled": true, "previews_enabled": false}
	if err := c.json(ctx, http.MethodPost, accountPath(account)+"/scripts/"+url.PathEscape(s.Name)+"/subdomain", enable, nil); err != nil {
		return "", err
	}
	return "https://" + s.Name + "." + subdomain + ".workers.dev", nil
}

func (c *Client) upload(ctx context.Context, account string, s Script, migrate bool) error {
	meta := map[string]any{
		"main_module":        mainModule,
		"compatibility_date": s.CompatibilityDate,
		"tags":               s.Tags,
		"bindings": []map[string]string{
			{"type": "durable_object_namespace", "name": "RELAY", "class_name": s.ClassName},
			{"type": "secret_text", "name": "ADMIN_HASH", "text": s.AdminHash},
			{"type": "plain_text", "name": "VERSION", "text": s.Version},
		},
	}
	if migrate {
		// The REST API takes a single object, unlike Wrangler's array.
		meta["migrations"] = map[string]any{"new_tag": migrationTag, "new_sqlite_classes": []string{s.ClassName}}
	}
	encoded, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	part := func(disposition, contentType string, data []byte) error {
		p, err := w.CreatePart(textproto.MIMEHeader{"Content-Disposition": {disposition}, "Content-Type": {contentType}})
		if err != nil {
			return err
		}
		_, err = p.Write(data)
		return err
	}
	if err := part(`form-data; name="metadata"`, "application/json", encoded); err != nil {
		return err
	}
	disposition := fmt.Sprintf(`form-data; name="%s"; filename="%s"`, mainModule, mainModule)
	if err := part(disposition, "application/javascript+module", []byte(s.Module)); err != nil {
		return err
	}
	if err := w.Close(); err != nil {
		return err
	}
	_, err = c.call(ctx, http.MethodPut, accountPath(account)+"/scripts/"+url.PathEscape(s.Name), w.FormDataContentType(), body.Bytes(), nil)
	return err
}

type subdomainResult struct {
	Subdomain string `json:"subdomain"`
}

// ensureSubdomain returns the account's workers.dev subdomain, registering a
// random one when it has none.
func (c *Client) ensureSubdomain(ctx context.Context, account string) (string, error) {
	path := accountPath(account) + "/subdomain"
	var got subdomainResult
	_, err := c.call(ctx, http.MethodGet, path, "", nil, &got)
	if err != nil && !hasCode(err, codeNotFound) {
		return "", err
	}
	for attempt := 0; got.Subdomain == ""; attempt++ {
		buf := make([]byte, 6)
		if _, err := rand.Read(buf); err != nil {
			return "", fmt.Errorf("cloudflare: generate subdomain: %w", err)
		}
		err := c.json(ctx, http.MethodPut, path, subdomainResult{"dory-" + hex.EncodeToString(buf)}, &got)
		if hasCode(err, codeSubdomainTaken) && attempt < 2 {
			continue
		}
		if err != nil {
			return "", onboarding(err)
		}
		break
	}
	if !subdomainName.MatchString(got.Subdomain) {
		return "", errors.New("cloudflare: invalid workers.dev subdomain")
	}
	return got.Subdomain, nil
}

// onboarding marks a refused registration as needing the dashboard, which is
// where Wrangler sends the user too. Auth, rate and server errors are kept.
func onboarding(err error) error {
	var e *APIError
	if errors.As(err, &e) && e.Status >= 400 && e.Status < 500 &&
		e.Status != http.StatusUnauthorized && e.Status != http.StatusForbidden &&
		e.Status != http.StatusTooManyRequests && e.Code != codeSubdomainTaken {
		return fmt.Errorf("%w: %w", ErrNeedsOnboarding, err)
	}
	return err
}

// Delete removes the Worker and its Durable Object only when it carries every
// given tag. A missing Worker is not an error.
func (c *Client) Delete(ctx context.Context, account, name string, tags []string) error {
	if account == "" || !scriptName.MatchString(name) {
		return errors.New("cloudflare: invalid account or script name")
	}
	existing, err := c.find(ctx, account, name)
	if err != nil || existing == nil {
		return err
	}
	if !existing.hasAll(tags) {
		return ErrNotOwned
	}
	_, err = c.call(ctx, http.MethodDelete, accountPath(account)+"/scripts/"+url.PathEscape(name), "", nil, nil)
	if hasCode(err, codeNotFound) {
		return nil
	}
	return err
}
