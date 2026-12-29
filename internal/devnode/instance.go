package devnode

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const (
	StatusStarting = "starting"
	StatusReady    = "ready"
	StatusFailed   = "failed"
	StatusStopped  = "stopped"
)

// Logs lists the log files of the instance processes.
type Logs struct {
	Core     string `json:"core"`
	Web      string `json:"web"`
	WebBuild string `json:"web_build,omitempty"`
	Emulator string `json:"emulator,omitempty"`
}

// Instance is the state a worktree's development supervisor publishes.
type Instance struct {
	Protocol      int    `json:"protocol"`
	ID            string `json:"id"`
	Worktree      string `json:"worktree"`
	Branch        string `json:"branch"`
	DataDir       string `json:"data_dir"`
	Status        string `json:"status"`
	Error         string `json:"error"`
	BuildError    string `json:"build_error"`
	SupervisorPID int    `json:"supervisor_pid"`
	CorePID       int    `json:"core_pid"`
	WebPID        int    `json:"web_pid"`
	WebBuildPID   int    `json:"web_build_pid,omitempty"`
	Android       bool   `json:"android,omitempty"`
	CorePort      int    `json:"core_port"`
	WebPort       int    `json:"web_port"`
	MeshPort      int    `json:"mesh_port"`
	URL           string `json:"url"`
	MCPURL        string `json:"mcp_url"`
	Seed          string `json:"seed"`
	StartedAt     string `json:"started_at"`
	Logs          Logs   `json:"logs"`
	RestartSeq    int    `json:"restart_seq"`
}

// Credentials are the local account and API token of a development instance.
type Credentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Token    string `json:"token"`
}

// StatusReport is the JSON printed by status: the instance plus the path of
// its credentials file.
type StatusReport struct {
	Instance
	Credentials string `json:"credentials"`
}

// InstanceID builds the stable folder name of a worktree: its base name and
// the first 8 hexadecimal characters of the SHA-256 of its absolute path.
func InstanceID(worktree string) string {
	abs, err := filepath.Abs(worktree)
	if err != nil {
		abs = worktree
	}
	abs = filepath.Clean(abs)
	sum := sha256.Sum256([]byte(abs))
	return filepath.Base(abs) + "-" + hex.EncodeToString(sum[:])[:8]
}

// ThreadsDir is the root folder that holds every development instance.
func ThreadsDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".dory", "dev-threads"), nil
}

// DataDir returns the data folder of the instance for a worktree.
func DataDir(worktree string) (string, error) {
	threads, err := ThreadsDir()
	if err != nil {
		return "", err
	}
	abs, err := filepath.Abs(worktree)
	if err != nil {
		return "", err
	}
	return filepath.Join(threads, InstanceID(abs)), nil
}

// LoadInstance reads and decodes instance.json.
func LoadInstance(dataDir string) (Instance, error) {
	var inst Instance
	data, err := os.ReadFile(filepath.Join(dataDir, "instance.json"))
	if err != nil {
		return inst, err
	}
	if err = json.Unmarshal(data, &inst); err != nil {
		return Instance{}, fmt.Errorf("instance.json: %w", err)
	}
	return inst, nil
}

// SaveInstance writes instance.json atomically with owner-only permissions.
func SaveInstance(dataDir string, inst Instance) error {
	data, err := json.Marshal(inst)
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(dataDir, "instance.json"), data, 0o600)
}

// CredentialsPath is where the credentials of an instance are stored.
func CredentialsPath(dataDir string) string {
	return filepath.Join(dataDir, "credentials.json")
}

// LoadCredentials reads and decodes credentials.json.
func LoadCredentials(dataDir string) (Credentials, error) {
	var creds Credentials
	data, err := os.ReadFile(CredentialsPath(dataDir))
	if err != nil {
		return creds, err
	}
	if err = json.Unmarshal(data, &creds); err != nil {
		return Credentials{}, fmt.Errorf("credentials.json: %w", err)
	}
	return creds, nil
}

// SaveCredentials writes credentials.json atomically with owner-only permissions.
func SaveCredentials(dataDir string, creds Credentials) error {
	data, err := json.Marshal(creds)
	if err != nil {
		return err
	}
	return writeFileAtomic(CredentialsPath(dataDir), data, 0o600)
}

// StatusJSON renders the status output with the credentials path.
func StatusJSON(inst Instance, dataDir string) ([]byte, error) {
	if inst.Protocol == 0 {
		inst.Protocol = DevProtocol
	}
	return json.Marshal(StatusReport{Instance: inst, Credentials: CredentialsPath(dataDir)})
}

// NewSecret returns a random URL-safe secret.
func NewSecret(bytes int) (string, error) {
	b := make([]byte, bytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer os.Remove(name)
	if err := tmp.Chmod(perm); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(name, path)
}

// lastLines returns the last n lines of text, without a trailing newline.
func lastLines(text string, n int) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.TrimRight(text, "\n")
	if text == "" {
		return ""
	}
	lines := strings.Split(text, "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}

// lastNonEmptyLine returns the last non-empty trimmed line of text.
func lastNonEmptyLine(text string) string {
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if line := strings.TrimSpace(lines[i]); line != "" {
			return line
		}
	}
	return ""
}
