//go:build linux

package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/devnode"
)

type subcommand func(root string, args []string) int

var subcommands = map[string]subcommand{
	"run":          cmdRun,
	"seed":         cmdSeed,
	"status":       cmdStatus,
	"restart":      cmdRestart,
	"stop":         cmdStop,
	"call":         cmdCall,
	"logs":         cmdLogs,
	"clip":         cmdClip,
	"android":      cmdAndroid,
	"keystore":     cmdKeystore,
	"hub":          cmdHub,
	"dev-app":      cmdDevApp,
	"replay-agent": cmdReplayAgent,
}

func main() {
	os.Exit(dispatch(os.Args[1:]))
}

func dispatch(args []string) int {
	if len(args) == 0 {
		usage()
		return 2
	}
	cmd, ok := subcommands[args[0]]
	if !ok {
		fmt.Fprintf(os.Stderr, "orden desconocida: %s\n", args[0])
		usage()
		return 2
	}
	if args[0] == "replay-agent" {
		return cmd("", args[1:])
	}
	root := os.Getenv("DORY_DEV_ROOT")
	if root == "" {
		cwd, err := os.Getwd()
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		root = cwd
	}
	return cmd(root, args[1:])
}

func usage() {
	fmt.Fprintln(os.Stderr, `uso: dory-dev <orden>

  run [--seed copy|demo|empty] [--android]   arranca el núcleo y Vite de este worktree
  seed --copy|--demo|--empty [--projects 5] [--threads 10]   siembra los datos
  status [--wait] [--timeout 120s]   muestra el estado de la instancia
  restart                recompila y reinicia el núcleo
  stop                   detiene la instancia y su emulador
  call [--list [filtro]] [--thread ID] <herramienta> [json|-]
  logs core|web|web-build|emulator|android [--since 5m] [--grep REGEXP] [--lines 100]
  clip <vídeo> [--gif]   recorta el vídeo y genera póster y GIF junto a él
  android [--build-only]   instala y abre Dory Dev en el emulador del hilo
  hub [install|uninstall]  sirve o gestiona el hub local en 127.0.0.1:7730
  dev-app                compila Dory Dev y muestra la ruta de la APK
  replay-agent           habla ACP por stdio con escenarios grabados`)
}

func supervisor(root string) (*devnode.Supervisor, error) {
	return devnode.NewSupervisor(root)
}

func cmdRun(root string, args []string) int {
	fs := flag.NewFlagSet("run", flag.ContinueOnError)
	seed := fs.String("seed", "", "semilla: copy, demo o empty")
	android := fs.Bool("android", false, "prepara la instancia para la app Android")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 0 {
		usage()
		return 2
	}
	s, err := supervisor(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	s.Android = *android
	if *seed != "" {
		if *seed != devnode.SeedCopy && *seed != devnode.SeedDemo && *seed != devnode.SeedEmpty {
			fmt.Fprintf(os.Stderr, "semilla desconocida: %s\n", *seed)
			return 2
		}
		s.Seed = *seed
	} else {
		s.Seed = devnode.SeedAuto
	}
	return s.Run()
}

func cmdSeed(root string, args []string) int {
	fs := flag.NewFlagSet("seed", flag.ContinueOnError)
	doCopy := fs.Bool("copy", false, "copiar datos saneados de producción")
	doDemo := fs.Bool("demo", false, "usar datos ficticios")
	doEmpty := fs.Bool("empty", false, "dejar la base vacía")
	projects := fs.Int("projects", devnode.DefaultSeedProjects, "proyectos con actividad reciente")
	threads := fs.Int("threads", devnode.DefaultSeedThreads, "hilos por grupo")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 0 {
		usage()
		return 2
	}
	modes := 0
	mode := ""
	if *doCopy {
		modes++
		mode = devnode.SeedCopy
	}
	if *doDemo {
		modes++
		mode = devnode.SeedDemo
	}
	if *doEmpty {
		modes++
		mode = devnode.SeedEmpty
	}
	if modes != 1 {
		fmt.Fprintln(os.Stderr, "uso: dory-dev seed --copy|--demo|--empty [--projects 5] [--threads 10]")
		return 2
	}
	s, err := supervisor(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if err := devnode.SeedInstance(context.Background(), s.DataDir, mode, *projects, *threads, os.Stderr); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

func cmdStatus(root string, args []string) int {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	wait := fs.Bool("wait", false, "esperar a ready o failed")
	timeout := fs.Duration("timeout", 120*time.Second, "tiempo máximo de espera")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 0 {
		usage()
		return 2
	}
	s, err := supervisor(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return s.Status(*wait, *timeout, os.Stdout)
}

func cmdRestart(root string, args []string) int {
	if len(args) != 0 {
		usage()
		return 2
	}
	s, err := supervisor(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if err := s.Restart(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	fmt.Println("reiniciado")
	return 0
}

func cmdStop(root string, args []string) int {
	if len(args) != 0 {
		usage()
		return 2
	}
	s, err := supervisor(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if err := s.Stop(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	fmt.Println("detenido")
	return 0
}

func parseCallArgs(args []string) (list bool, thread string, positional []string, err error) {
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			positional = append(positional, args[i+1:]...)
			break
		}
		switch {
		case arg == "--list":
			list = true
		case strings.HasPrefix(arg, "--list="):
			value, parseErr := strconv.ParseBool(strings.TrimPrefix(arg, "--list="))
			if parseErr != nil {
				return false, "", nil, fmt.Errorf("valor de --list inválido: %s", strings.TrimPrefix(arg, "--list="))
			}
			list = value
		case arg == "--thread":
			if i+1 >= len(args) {
				return false, "", nil, errors.New("falta el ID de --thread")
			}
			i++
			thread = args[i]
		case strings.HasPrefix(arg, "--thread="):
			thread = strings.TrimPrefix(arg, "--thread=")
		case strings.HasPrefix(arg, "-") && arg != "-":
			return false, "", nil, fmt.Errorf("indicador desconocido: %s", arg)
		default:
			positional = append(positional, arg)
		}
	}
	return list, thread, positional, nil
}

func readCallArgument(arg string) (string, error) {
	if arg != "-" {
		return arg, nil
	}
	data, err := io.ReadAll(os.Stdin)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func cmdCall(root string, args []string) int {
	list, thread, positional, err := parseCallArgs(args)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	s, err := supervisor(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if list {
		if len(positional) > 1 {
			fmt.Fprintln(os.Stderr, "uso: dory-dev call --list [filtro]")
			return 2
		}
		filter := ""
		if len(positional) == 1 {
			filter = positional[0]
		}
		inst, token, err := devnode.InstanceForCall(s.DataDir)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		if err := devnode.ListTools(context.Background(), inst.MCPURL, token, thread, filter, os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		return 0
	}
	if len(positional) < 1 || len(positional) > 2 {
		fmt.Fprintln(os.Stderr, "uso: dory-dev call <herramienta> [json|-] [--thread ID]")
		return 2
	}
	tool := positional[0]
	rawArgs := ""
	if len(positional) == 2 {
		rawArgs, err = readCallArgument(positional[1])
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
	}
	if rawArgs != "" {
		trimmed := strings.TrimSpace(rawArgs)
		if trimmed != "" && trimmed != "null" {
			var obj map[string]any
			if err := json.Unmarshal([]byte(trimmed), &obj); err != nil {
				fmt.Fprintf(os.Stderr, "argumentos JSON inválidos: %v\n", err)
				return 1
			}
		}
	}
	inst, token, err := devnode.InstanceForCall(s.DataDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	isErr, err := devnode.CallTool(context.Background(), s.DataDir, inst.MCPURL, token, thread, tool, rawArgs, os.Stdout, os.Stderr)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if isErr {
		return 1
	}
	return 0
}

func parseLogsArgs(args []string) (stream string, opts devnode.LogOptions, err error) {
	opts.Lines = 100
	var positional []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			positional = append(positional, args[i+1:]...)
			break
		}
		switch {
		case arg == "--since" || strings.HasPrefix(arg, "--since="):
			value := strings.TrimPrefix(arg, "--since=")
			if arg == "--since" {
				if i+1 >= len(args) {
					return "", opts, errors.New("falta la duración de --since")
				}
				i++
				value = args[i]
			}
			d, parseErr := time.ParseDuration(value)
			if parseErr != nil {
				return "", opts, fmt.Errorf("duración inválida para --since: %s", value)
			}
			opts.Since = d
		case arg == "--grep" || strings.HasPrefix(arg, "--grep="):
			value := strings.TrimPrefix(arg, "--grep=")
			if arg == "--grep" {
				if i+1 >= len(args) {
					return "", opts, errors.New("falta la expresión de --grep")
				}
				i++
				value = args[i]
			}
			opts.Grep = value
		case arg == "--lines" || strings.HasPrefix(arg, "--lines="):
			value := strings.TrimPrefix(arg, "--lines=")
			if arg == "--lines" {
				if i+1 >= len(args) {
					return "", opts, errors.New("falta el número de --lines")
				}
				i++
				value = args[i]
			}
			n, parseErr := strconv.Atoi(value)
			if parseErr != nil {
				return "", opts, fmt.Errorf("número inválido para --lines: %s", value)
			}
			opts.Lines = n
		case strings.HasPrefix(arg, "-"):
			return "", opts, fmt.Errorf("indicador desconocido: %s", arg)
		default:
			positional = append(positional, arg)
		}
	}
	if len(positional) != 1 {
		return "", opts, errors.New("uso: dory-dev logs core|web|web-build|emulator|android [--since 5m] [--grep REGEXP] [--lines 100]")
	}
	return positional[0], opts, nil
}

func cmdLogs(root string, args []string) int {
	stream, opts, err := parseLogsArgs(args)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	s, err := supervisor(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if stream == "android" {
		if err := s.AndroidLogs(context.Background(), opts, os.Stdout, time.Now()); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		return 0
	}
	if err := devnode.ReadLogs(s.DataDir, stream, opts, os.Stdout, time.Now()); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

func cmdAndroid(root string, args []string) int {
	fs := flag.NewFlagSet("android", flag.ContinueOnError)
	buildOnly := fs.Bool("build-only", false, "solo deja la APK en la caché")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 0 {
		usage()
		return 2
	}
	if *buildOnly {
		res, err := devnode.BuildAPK(context.Background(), root, devnode.VariantTrial, nil)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		data, err := json.Marshal(res)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		fmt.Println(string(data))
		return 0
	}
	s, err := supervisor(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	res, err := s.AndroidInstall(context.Background())
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	data, err := json.Marshal(res)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	fmt.Println(string(data))
	return 0
}

func cmdClip(_ string, args []string) int {
	var withGIF bool
	var positional []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--gif" {
			withGIF = true
			continue
		}
		if arg == "--" {
			positional = append(positional, args[i+1:]...)
			break
		}
		positional = append(positional, arg)
	}
	if len(positional) != 1 {
		fmt.Fprintln(os.Stderr, "uso: dory-dev clip <vídeo> [--gif]")
		return 2
	}
	result, err := devnode.Clip(positional[0], withGIF)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	data, err := json.Marshal(result)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	fmt.Println(string(data))
	return 0
}

func cmdReplayAgent(_ string, args []string) int {
	if len(args) != 0 {
		usage()
		return 2
	}
	if err := devnode.RunReplayAgent(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}
