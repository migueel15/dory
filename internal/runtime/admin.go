package runtime

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/procpool"
	"github.com/migueel15/dory/internal/shellenv"
)

type Job = procpool.Job

var ErrJobInputClosed = procpool.ErrJobInputClosed

// ErrProvidersLocked protects the harnesses of the user from an isolated node.
var ErrProvidersLocked = apperr.New(apperr.Forbidden, "installing, updating or logging in to a harness is disabled in this development node")

func detectAdmin(ctx context.Context, admin harness.Admin, st *Status) {
	if !st.Installed || st.Version == "" {
		if st.Installed {
			st.CheckError = "version"
		}
		if len(admin.InstallCommand()) > 0 {
			st.Capabilities = append(st.Capabilities, "install")
		}
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var err error
	st.LoggedIn, st.Account, err = admin.Session(ctx)
	if err != nil {
		st.CheckError = "session"
	}
	if len(admin.LoginCommand()) > 0 {
		st.Capabilities = append(st.Capabilities, "login")
	}
	if la, ok := admin.(harness.LogoutAdmin); ok && len(la.LogoutCommand()) > 0 {
		st.Capabilities = append(st.Capabilities, "logout")
	}
	if len(admin.UpdateCommand()) > 0 {
		st.Capabilities = append(st.Capabilities, "update")
	}
}

func (m *Manager) RefreshProviders(ctx context.Context) []Status {
	shellenv.Refresh(ctx, 0)
	m.invalidate()
	return m.Providers(ctx)
}

func (m *Manager) StartJob(provider, kind string) (*Job, error) {
	if m.ProvidersLocked {
		return nil, ErrProvidersLocked
	}
	p, ok := m.registry.Get(provider)
	if !ok || p.Admin == nil {
		return nil, ErrProvider
	}
	var args []string
	switch kind {
	case "login":
		args = p.Admin.LoginCommand()
	case "update":
		args = p.Admin.UpdateCommand()
	case "install":
		args = p.Admin.InstallCommand()
	default:
		return nil, errors.New("unknown job " + kind)
	}
	finished := func() {
		if kind == "install" || kind == "update" {
			// Installers may add a new directory to the shell profile.
			shellenv.Refresh(context.Background(), 0)
		}
		m.invalidate()
	}
	return m.pool.StartJob(provider, kind, args, accountEnvironment(p.Accounts),
		kind == "login" && p.Info().Capabilities.LoginCode, kind == "login" && p.Info().Capabilities.InteractiveLogin, finished)
}

func (m *Manager) LogoutProvider(ctx context.Context, provider string) error {
	if m.ProvidersLocked {
		return ErrProvidersLocked
	}
	p, ok := m.registry.Get(provider)
	if !ok || p.Admin == nil {
		return ErrProvider
	}
	la, ok := p.Admin.(harness.LogoutAdmin)
	if !ok {
		return ErrProvider
	}
	args := la.LogoutCommand()
	if len(args) == 0 {
		return ErrProvider
	}
	run, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cmd := cmdexec.CommandContext(run, args[0], args[1:]...)
	cmd.Env = accountEnvironment(p.Accounts)
	out, err := cmd.CombinedOutput()
	m.invalidate()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg != "" {
			return errors.New(msg)
		}
		return err
	}
	return nil
}

func (m *Manager) SubmitLoginCode(id, code string) error { return m.pool.SubmitLoginCode(id, code) }
func (m *Manager) JobState(id string) (Job, bool)        { return m.pool.JobState(id) }

func accountEnvironment(a harness.AccountSupport) []string {
	if a == nil {
		return nil
	}
	return a.Environ()
}

// UpdateAll runs the update command of every installed harness, one after
// another, and returns the error of each one that failed.
func (m *Manager) UpdateAll(ctx context.Context) map[string]string {
	failed := map[string]string{}
	for _, st := range m.Providers(ctx) {
		p, ok := m.registry.Get(st.ID)
		if !ok || p.Admin == nil || !st.Installed {
			continue
		}
		args := p.Admin.UpdateCommand()
		if len(args) == 0 {
			continue
		}
		if m.ProvidersLocked {
			failed[st.ID] = ErrProvidersLocked.Error()
			continue
		}
		run, cancel := context.WithTimeout(ctx, 10*time.Minute)
		upd := cmdexec.CommandContext(run, args[0], args[1:]...)
		upd.Env = accountEnvironment(p.Accounts)
		out, err := upd.CombinedOutput()
		cancel()
		if err != nil {
			failed[st.ID] = strings.TrimSpace(string(out))
		}
	}
	return failed
}

func (m *Manager) LoginInput(id, data string) error { return m.pool.LoginInput(id, data) }
