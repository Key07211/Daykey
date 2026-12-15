package main

import (
	"bufio"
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
func (c *client) connect() (io.ReadWriteCloser, *bridgeConfig, error) {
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
	if lerr := launch(exec.Command(appPath, "--hidden")); lerr != nil {
		return nil, nil, errNotRunning
	}
	deadline := time.Now().Add(c.launchWait)
	for time.Now().Before(deadline) {
		time.Sleep(400 * time.Millisecond)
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
	conn, cfg, err := c.connect()
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	line, err := json.Marshal(map[string]any{"token": cfg.Token, "agent": c.agent, "op": op, "args": args, "bridge": version})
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
	case <-time.After(c.timeout):
		conn.Close()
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
