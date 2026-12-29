package devnode

// DevProtocol is the version of the HTTP protocol served by the development hub.
const DevProtocol = 1

// HubPort is the loopback TCP port where the development hub listens.
const HubPort = 7730

// HubChanges reports which client directories differ from the default branch.
type HubChanges struct {
	Mobile  bool `json:"mobile"`  // Changes exist under mobile/.
	Desktop bool `json:"desktop"` // Changes exist under desktop/.
}

// HubWorktree describes a development worktree and its supervised environment.
type HubWorktree struct {
	ID           string      `json:"id"`   // InstanceID(path)
	Name         string      `json:"name"` // filepath.Base(path): thread id for Dory worktrees
	Path         string      `json:"path"`
	Branch       string      `json:"branch"`
	Status       string      `json:"status"` // stopped, starting, ready or failed
	Error        string      `json:"error"`
	BuildError   string      `json:"build_error"`
	Outdated     bool        `json:"outdated"`
	StartedByHub bool        `json:"started_by_hub"`
	Seed         string      `json:"seed"`
	CorePort     int         `json:"core_port"`
	MeshPort     int         `json:"mesh_port"`
	Changes      *HubChanges `json:"changes,omitempty"`
}

// HubApkState reports the build status and artifact metadata of a development APK.
type HubApkState struct {
	State       string `json:"state"` // building, ready or failed
	Fingerprint string `json:"fingerprint"`
	SHA256      string `json:"sha256"`
	Size        int64  `json:"size"`
	Error       string `json:"error"`
}
