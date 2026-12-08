//go:build windows

package dictation

import "golang.org/x/sys/windows"

func openTranscribeLib(path string) (uintptr, error) {
	handle, err := windows.LoadLibraryEx(
		path,
		0,
		windows.LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR|windows.LOAD_LIBRARY_SEARCH_DEFAULT_DIRS,
	)
	return uintptr(handle), err
}
