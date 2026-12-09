package cmdexec

import "strings"

// isBatchFile reports whether path refers to a Windows batch script (.cmd or .bat).
func isBatchFile(path string) bool {
	lower := strings.ToLower(strings.TrimSpace(path))
	return strings.HasSuffix(lower, ".cmd") || strings.HasSuffix(lower, ".bat")
}

// buildBatchCmdLine builds a SysProcAttr.CmdLine string that invokes target
// (.cmd/.bat) via comspec with /d /s /c so Windows executes the batch shim
// without ERROR_BAD_EXE_FORMAT and without flashing a console window.
func buildBatchCmdLine(comspec, target string, args []string) string {
	var inner strings.Builder
	inner.WriteString(quoteBatchArg(target))
	for _, arg := range args {
		inner.WriteByte(' ')
		inner.WriteString(quoteBatchArg(arg))
	}
	return quoteBatchArg(comspec) + ` /d /s /c "` + inner.String() + `"`
}

// quoteBatchArg quotes a single argument for Windows CreateProcess / cmd.exe /s /c.
func quoteBatchArg(s string) string {
	if s == "" {
		return `""`
	}
	needsQuote := false
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case ' ', '\t', '"', '&', '|', '<', '>', '(', ')', '^', '%', '!', ';', ',', '=':
			needsQuote = true
		}
		if needsQuote {
			break
		}
	}
	if !needsQuote {
		return s
	}

	var b strings.Builder
	b.WriteByte('"')
	slashes := 0
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '\\':
			slashes++
		case '"':
			for j := 0; j < slashes*2+1; j++ {
				b.WriteByte('\\')
			}
			b.WriteByte('"')
			slashes = 0
		default:
			for j := 0; j < slashes; j++ {
				b.WriteByte('\\')
			}
			slashes = 0
			b.WriteByte(s[i])
		}
	}
	for j := 0; j < slashes*2; j++ {
		b.WriteByte('\\')
	}
	b.WriteByte('"')
	return b.String()
}
