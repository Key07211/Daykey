package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

type bridgeConfig struct {
	Pipe    string `json:"pipe"`
	Token   string `json:"token"`
	AppPath string `json:"appPath"`
	Version string `json:"version"`
}

// AppError is an answer from the app that says no: locked, denied, not-found and so on.
type AppError struct {
	Code       string            `json:"code"`
	Message    string            `json:"message"`
	Candidates []json.RawMessage `json:"candidates,omitempty"`
}

func (e *AppError) Error() string { return e.Message }

type client struct {
	agent      string
	configPath string
	timeout    time.Duration
	launchWait time.Duration
}

func newClient(agent string) *client {
	return &client{agent: agent, configPath: configPath(), timeout: 6 * time.Minute, launchWait: 40 * time.Second}
}

// %APPDATA%\Daykey\bridge.json on Windows, ~/.config/Daykey/bridge.json elsewhere: where Electron keeps the app's
// own files.
func configPath() string {
	if p := os.Getenv("DAYKEY_BRIDGE_CONFIG"); p != "" {
		return p
	}
	if runtime.GOOS == "windows" {
		return filepath.Join(os.Getenv("APPDATA"), "Daykey", "bridge.json")
	}
	base := os.Getenv("XDG_CONFIG_HOME")
	if base == "" {
		home, _ := os.UserHomeDir()
		base = filepath.Join(home, ".config")
	}
	return filepath.Join(base, "Daykey", "bridge.json")
}

func (c *client) readConfig() (*bridgeConfig, error) {
	raw, err := os.ReadFile(c.configPath)
	if err != nil {
		return nil, err
	}
	var cfg bridgeConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, fmt.Errorf("bridge.json is damaged: %w", err)
	}
	if cfg.Pipe == "" || cfg.Token == "" {
		return nil, errors.New("bridge.json is incomplete")
	}
	return &cfg, nil
}

var errNotRunning = &AppError{Code: "not-running", Message: "Daykey is not running. Ask the user to open Daykey."}

// connect finds the running app, starting it (hidden, so only its unlock panel shows) when it is not running.
func (c *client) connect(ctx context.Context) (io.ReadWriteCloser, *bridgeConfig, error) {
	cfg, err := c.readConfig()
	if err == nil {
		if conn, derr := dial(cfg.Pipe, 3*time.Second); derr == nil {
			return conn, cfg, nil
		}
	}
	appPath := ""
	if cfg != nil {
		appPath = cfg.AppPath
	}
	if appPath == "" {
		return nil, nil, errNotRunning
	}
	if _, serr := os.Stat(appPath); serr != nil {
		return nil, nil, errNotRunning
	}
	if ctx.Err() != nil {
		return nil, nil, ctx.Err()
	}
	if lerr := launch(exec.Command(appPath, "--hidden")); lerr != nil {
		return nil, nil, errNotRunning
	}
	deadline := time.Now().Add(c.launchWait)
	for time.Now().Before(deadline) {
		select {
		case <-ctx.Done():
			return nil, nil, ctx.Err()
		case <-time.After(400 * time.Millisecond):
		}
		fresh, rerr := c.readConfig()
		if rerr != nil || (cfg != nil && fresh.Token == cfg.Token) {
			continue
		}
		if conn, derr := dial(fresh.Pipe, 2*time.Second); derr == nil {
			return conn, fresh, nil
		}
	}
	return nil, nil, errNotRunning
}

type response struct {
	OK     bool            `json:"ok"`
	Result json.RawMessage `json:"result"`
	Error  *AppError       `json:"error"`
}

// call sends one request and waits for its answer. The app may be waiting for the user, so the wait is long.
func (c *client) call(op string, args any) (json.RawMessage, error) {
	return c.callContext(context.Background(), op, args)
}

func (c *client) callContext(parent context.Context, op string, args any) (json.RawMessage, error) {
	budget := c.timeout
	if op == "propose" && budget == 6*time.Minute {
		budget = 14 * time.Minute
	}
	ctx, cancel := context.WithTimeout(parent, budget)
	defer cancel()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	conn, cfg, err := c.connect(ctx)
	if err != nil {
		return nil, err
	}
	return c.exchange(ctx, conn, cfg.Token, op, args)
}

func (c *client) exchange(ctx context.Context, conn io.ReadWriteCloser, token, op string, args any) (json.RawMessage, error) {
	defer conn.Close()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	deadline, _ := ctx.Deadline()
	line, err := json.Marshal(map[string]any{"deadlineMs": deadline.UnixMilli(), "token": token, "agent": c.agent, "op": op, "args": args, "bridge": version})
	if err != nil {
		return nil, err
	}
	done := make(chan struct{})
	var resp response
	var readErr error
	go func() {
		defer close(done)
		if _, werr := conn.Write(append(line, '\n')); werr != nil {
			readErr = werr
			return
		}
		reader := bufio.NewReaderSize(conn, 64*1024)
		text, rerr := reader.ReadBytes('\n')
		if rerr != nil && len(text) == 0 {
			readErr = rerr
			return
		}
		readErr = json.Unmarshal(text, &resp)
	}()
	select {
	case <-done:
	case <-ctx.Done():
		if errors.Is(ctx.Err(), context.Canceled) {
			return nil, ctx.Err()
		}
		return nil, &AppError{Code: "timeout", Message: "Daykey did not answer in time."}
	}
	if readErr != nil {
		return nil, fmt.Errorf("lost the connection to Daykey: %w", readErr)
	}
	if !resp.OK {
		if resp.Error == nil {
			return nil, &AppError{Code: "error", Message: "Daykey refused the request."}
		}
		return nil, resp.Error
	}
	return resp.Result, nil
}
