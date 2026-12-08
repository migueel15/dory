//go:build !windows

package dictation

import "github.com/ebitengine/purego"

func openTranscribeLib(path string) (uintptr, error) {
	return purego.Dlopen(path, purego.RTLD_NOW|purego.RTLD_GLOBAL)
}
