package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"
)

const outputLimit = 64 * 1024

type runResult struct {
	ExitCode  int    `json:"exitCode"`
	Stdout    string `json:"stdout"`
	Stderr    string `json:"stderr"`
	Truncated bool   `json:"truncated,omitempty"`
	TimedOut  bool   `json:"timedOut,omitempty"`
}

// fetchSecrets asks the app for the values; the user sees the command and the entries in the panel.
func fetchSecrets(c *client, env map[string]string, command, cwd string) (map[string]string, error) {
	raw, err := c.call("secrets", map[string]any{"env": env, "command": command, "cwd": cwd})
	if err != nil {
		return nil, err
	}
	var answer struct {
		Env map[string]string `json:"env"`
	}
	if err := json.Unmarshal(raw, &answer); err != nil {
		return nil, err
	}
	return answer.Env, nil
}

func withEnv(base []string, secrets map[string]string) []string {
	out := make([]string, 0, len(base)+len(secrets))
	for _, item := range base {
		name := item
		if i := strings.IndexByte(item, '='); i > 0 {
			name = item[:i]
		}
		if _, replaced := secrets[name]; replaced {
			continue
		}
		if _, replaced := secrets[strings.ToUpper(name)]; replaced && isWindows() {
			continue
		}
		out = append(out, item)
	}
	for name, value := range secrets {
		out = append(out, name+"="+value)
	}
	return out
}

// runMasked starts cmd with the secrets in its environment and returns its output with every secret masked.
func runMasked(cmd *exec.Cmd, secrets map[string]string, timeout time.Duration) runResult {
	return runMaskedContext(context.Background(), cmd, secrets, timeout)
}

func runMaskedContext(ctx context.Context, cmd *exec.Cmd, secrets map[string]string, timeout time.Duration) runResult {
	cmd.Env = withEnv(os.Environ(), secrets)
	stdout := &capped{limit: outputLimit}
	stderr := &capped{limit: outputLimit}
	outMask := newMasker(stdout, secrets)
	errMask := newMasker(stderr, secrets)
	cmd.Stdout = outMask
	cmd.Stderr = errMask
	cmd.Stdin = nil
	prepareTree(cmd)
	result := runResult{}
	if ctx.Err() != nil {
		return runResult{ExitCode: -1}
	}
	cmd.WaitDelay = 2 * time.Second
	if err := cmd.Start(); err != nil {
		result.ExitCode = -1
		result.Stderr = maskString(err.Error(), secrets)
		return result
	}
	waited := make(chan error, 1)
	go func() { waited <- cmd.Wait() }()
	var err error
	select {
	case err = <-waited:
	case <-ctx.Done():
		killTree(cmd)
		err = <-waited
	case <-time.After(timeout):
		killTree(cmd)
		result.TimedOut = true
		err = <-waited
	}
	outMask.Flush()
	errMask.Flush()
	result.Stdout = stdout.String()
	result.Stderr = stderr.String()
	result.Truncated = stdout.dropped > 0 || stderr.dropped > 0
	var exitErr *exec.ExitError
	switch {
	case err == nil:
	case errors.As(err, &exitErr):
		result.ExitCode = exitErr.ExitCode()
	default:
		result.ExitCode = -1
	}
	return result
}

func maskString(text string, secrets map[string]string) string {
	var out strings.Builder
	m := newMasker(&out, secrets)
	m.Write([]byte(text))
	m.Flush()
	return out.String()
}

// runCLI: daykey-bridge run -e OPENAI_API_KEY -e DB_PASSWORD=k_ab12cd -- python app.py
// Output is masked line by line as it arrives; the exit code is the command's.
func runCLI(agent string, args []string) int {
	env := map[string]string{}
	cwd := ""
	i := 0
	for ; i < len(args); i++ {
		arg := args[i]
		switch {
		case arg == "--":
			i++
			goto command
		case arg == "-e" || arg == "--env":
			if i+1 >= len(args) {
				fmt.Fprintln(os.Stderr, "daykey run: -e needs NAME or NAME=ref")
				return 2
			}
			i++
			name, ref, _ := strings.Cut(args[i], "=")
			env[name] = ref
		case arg == "--cwd":
			if i+1 >= len(args) {
				fmt.Fprintln(os.Stderr, "daykey run: --cwd needs a folder")
				return 2
			}
			i++
			cwd = args[i]
		default:
			goto command
		}
	}
command:
	rest := args[i:]
	if len(rest) == 0 || len(env) == 0 {
		fmt.Fprintln(os.Stderr, "usage: daykey-bridge run -e NAME[=ref] [-e ...] [--cwd DIR] -- COMMAND [ARGS...]")
		return 2
	}
	c := newClient(agent)
	secrets, err := fetchSecrets(c, env, strings.Join(rest, " "), cwd)
	if err != nil {
		fmt.Fprintln(os.Stderr, "daykey run:", err)
		return 3
	}
	cmd := exec.Command(rest[0], rest[1:]...)
	if cwd != "" {
		cmd.Dir = cwd
	}
	cmd.Env = withEnv(os.Environ(), secrets)
	cmd.Stdin = os.Stdin
	outMask := newMasker(os.Stdout, secrets)
	errMask := newMasker(os.Stderr, secrets)
	cmd.Stdout = outMask
	cmd.Stderr = errMask
	err = cmd.Run()
	outMask.Flush()
	errMask.Flush()
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		return exitErr.ExitCode()
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "daykey run:", maskString(err.Error(), secrets))
		return 127
	}
	return 0
}

func statusCLI() int {
	raw, err := newClient("cli").call("status", map[string]any{})
	if err != nil {
		fmt.Fprintln(os.Stderr, "daykey:", err)
		return 1
	}
	fmt.Println(string(raw))
	return 0
}

var _ io.Writer = (*masker)(nil)
