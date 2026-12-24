//go:build dorydev

package config

import "os"

func isolated() bool { return os.Getenv("DORY_ISOLATED") == "1" }
