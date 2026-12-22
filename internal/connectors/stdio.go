package connectors

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"

	"github.com/migueel15/dory/internal/cmdexec"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// Only the transport marker travels through the mesh. The launch specification
// belongs to the local vault and cannot be supplied by a replicated record.
const StdioURL = "stdio://localhost"

type StdioConfig struct {
	Command string            `json:"command"`
	Args    []string          `json:"args,omitempty"`
	Env     map[string]string `json:"env,omitempty"`
}

func (c *StdioConfig) Valid() bool {
	if c == nil || strings.TrimSpace(c.Command) == "" || strings.ContainsRune(c.Command, 0) {
		return false
	}
	for _, arg := range c.Args {
		if strings.ContainsRune(arg, 0) {
			return false
		}
	}
	for k, v := range c.Env {
		if k == "" || strings.ContainsAny(k, "=\x00") || strings.ContainsRune(v, 0) {
			return false
		}
	}
	return true
}

func (g *gateway) connectStdio(ctx context.Context, conn Connector) (*sdk.ClientSession, error) {
	if g.vault == nil || conn.OwnerNode == "" || conn.OwnerNode != g.nodeID || conn.Auth != AuthNone {
		return nil, errors.New("Autoriza el servidor en el nodo de origen.")
	}
	cred, ok, err := g.vault.Get(ctx, conn.ID)
	if err != nil || !ok || !cred.Stdio.Valid() {
		return nil, errors.New("Falta la configuración local autorizada. Vuelve a importar el servidor.")
	}
	spec := cred.Stdio
	// The SDK owns the process for the session, beyond the initiating HTTP request.
	path, err := exec.LookPath(spec.Command)
	if err != nil {
		return nil, errors.New("No se encuentra el ejecutable MCP. Comprueba su ruta en el nodo de origen.")
	}
	cmd := cmdexec.Command(path, spec.Args...)
	cmd.Env = []string{}
	for _, key := range []string{"HOME", "USER", "PATH", "LANG", "TMPDIR", "XDG_RUNTIME_DIR", "DISPLAY", "WAYLAND_DISPLAY", "SYSTEMROOT", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "TEMP"} {
		if v, ok := os.LookupEnv(key); ok {
			cmd.Env = append(cmd.Env, key+"="+v)
		}
	}
	for k, v := range spec.Env {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	ctx, cancel := context.WithTimeout(ctx, toolsListTimeout)
	defer cancel()
	session, err := g.client.Connect(ctx, &sdk.CommandTransport{Command: cmd}, nil)
	if err != nil {
		return nil, errors.New("No se pudo iniciar la sesión stdio. Revisa el comando, sus dependencias y la aplicación local.")
	}
	return session, nil
}
