package cmdexec

import "testing"

func TestIsBatchFile(t *testing.T) {
	tests := []struct {
		path string
		want bool
	}{
		{path: `C:\Program Files\nodejs\npm.cmd`, want: true},
		{path: `C:\Users\dev\AppData\Roaming\npm\opencode.CMD`, want: true},
		{path: `C:\tools\codex.bat`, want: true},
		{path: `script.BaT`, want: true},
		{path: `  C:\tools\run.cmd  `, want: true},
		{path: `C:\Windows\System32\cmd.exe`, want: false},
		{path: `git`, want: false},
		{path: `my.cmd.exe`, want: false},
		{path: `my.bat.ps1`, want: false},
		{path: ``, want: false},
	}
	for _, tt := range tests {
		if got := isBatchFile(tt.path); got != tt.want {
			t.Errorf("isBatchFile(%q) = %v, want %v", tt.path, got, tt.want)
		}
	}
}

func TestQuoteBatchArg(t *testing.T) {
	tests := []struct {
		in   string
		want string
	}{
		{in: "", want: `""`},
		{in: "simple", want: "simple"},
		{in: "--version", want: "--version"},
		{in: `C:\tools\npm.cmd`, want: `C:\tools\npm.cmd`},
		{in: `C:\Program Files\nodejs\npm.cmd`, want: `"C:\Program Files\nodejs\npm.cmd"`},
		{in: `hello "world"`, want: `"hello \"world\""`},
		{in: `C:\dir with space\`, want: `"C:\dir with space\\"`},
		{in: `a\"b`, want: `"a\\\"b"`},
		{in: `a&b`, want: `"a&b"`},
		{in: `a|b`, want: `"a|b"`},
		{in: `a<b`, want: `"a<b"`},
		{in: `a>b`, want: `"a>b"`},
		{in: `(foo)`, want: `"(foo)"`},
		{in: `foo=bar`, want: `"foo=bar"`},
		{in: `a;b`, want: `"a;b"`},
		{in: `a,b`, want: `"a,b"`},
		{in: `a^b`, want: `"a^b"`},
		{in: `%PATH%`, want: `"%PATH%"`},
	}
	for _, tt := range tests {
		if got := quoteBatchArg(tt.in); got != tt.want {
			t.Errorf("quoteBatchArg(%q) = %q, want %q", tt.in, got, tt.want)
		}
	}
}

func TestBuildBatchCmdLine(t *testing.T) {
	tests := []struct {
		name    string
		comspec string
		target  string
		args    []string
		want    string
	}{
		{
			name:    "simple shim without args",
			comspec: `C:\Windows\System32\cmd.exe`,
			target:  `C:\Users\dev\npm\opencode.cmd`,
			args:    nil,
			want:    `C:\Windows\System32\cmd.exe /d /s /c "C:\Users\dev\npm\opencode.cmd"`,
		},
		{
			name:    "path with spaces and mixed args",
			comspec: `C:\Windows\System32\cmd.exe`,
			target:  `C:\Program Files\nodejs\npm.cmd`,
			args:    []string{"run", "build", "--", "--msg", `hello "world"`, "a&b", ""},
			want:    `C:\Windows\System32\cmd.exe /d /s /c ""C:\Program Files\nodejs\npm.cmd" run build -- --msg "hello \"world\"" "a&b" """`,
		},
		{
			name:    "comspec with spaces",
			comspec: `C:\Custom Shell\cmd.exe`,
			target:  `C:\tools\codex.bat`,
			args:    []string{"--model=gpt-5"},
			want:    `"C:\Custom Shell\cmd.exe" /d /s /c "C:\tools\codex.bat "--model=gpt-5""`,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := buildBatchCmdLine(tt.comspec, tt.target, tt.args); got != tt.want {
				t.Errorf("buildBatchCmdLine() =\n  %q\nwant:\n  %q", got, tt.want)
			}
		})
	}
}
