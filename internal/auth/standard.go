//go:build !dorydev

package auth

import (
	"net/http"

	"github.com/migueel15/dory/internal/config"
)

func localDevelopment(*http.Request, config.Config) bool { return false }
