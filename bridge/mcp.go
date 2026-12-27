package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"
	"time"
)

var protocolVersions = []string{"2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"}

type rpcMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type tool struct {
	Name        string         `json:"name"`
	Title       string         `json:"title,omitempty"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
	Annotations map[string]any `json:"annotations,omitempty"`
}

func object(props map[string]any, required ...string) map[string]any {
	schema := map[string]any{"type": "object", "properties": props, "additionalProperties": false}
	if len(required) > 0 {
		schema["required"] = required
	}
	return schema
}

func str(description string) map[string]any {
	return map[string]any{"type": "string", "description": description}
}

const instructions = `Daykey is the user's local password vault. Use it instead of asking the user to paste a password or API key.

Rules the user has set for every agent:
1. Never read a secret. Do not print, echo, log, decode, screenshot or summarise a password or key, and do not ask the user for one.
2. After daykey_fill, do not read what was typed: no reading the field's value, no page text or DOM dump of the form, no script that touches the input. Submit right away (daykey_fill submits by default) and carry on with the page that follows.
3. Before daykey_fill, focus the field in the entry's own sign-in page with your own tools. Daykey checks the focus first: it types only into a text field of a page on the entry's site, a password only into a password box, and otherwise refuses without typing and says where focus was.
4. Use daykey_run for commands that need a key; its output is masked. Do not try to get around the masking.

Find entries with daykey_list (it returns refs, never secrets), then use a ref:
- daykey_fill types a login into the focused field and presses Enter;
- daykey_run runs a command with secrets in environment variables and returns the output with secrets masked;
- daykey_copy puts a secret on the clipboard for 30 seconds.
The user approves each request in a Daykey panel, and every request is logged.
daykey_read returns a secret as text only for entries the user explicitly opened for reading; anything returned that way stays in this conversation, so use it only when nothing else works.`

func tools() []tool {
	ref := str("The ref of an entry, from daykey_list.")
	return []tool{
		{Name: "daykey_status", Title: "Daykey status", Description: "Check whether Daykey is running and unlocked, and when it locks again.",
			InputSchema: object(map[string]any{}), Annotations: map[string]any{"readOnlyHint": true}},
		{Name: "daykey_list", Title: "Find logins and API keys", Description: "List or search saved logins and API keys. Returns refs, titles, sites, user names and environment variable names. Never returns passwords or keys. If Daykey is locked, the user is asked to unlock it.",
			InputSchema: object(map[string]any{
				"query": str("Words to match against the title, site, user name or variable name, e.g. \"github\" or \"OPENAI\"."),
				"kind":  map[string]any{"type": "string", "enum": []string{"login", "apikey", "note"}, "description": "Only this kind of entry."},
			}), Annotations: map[string]any{"readOnlyHint": true}},
		{Name: "daykey_fill", Title: "Type a login into the focused field", Description: "Type a saved user name and/or password into the field that has keyboard focus on the user's screen, like a person typing, then press Enter to submit. Focus the field first (for example click it with your browser tool). Daykey types only into a text field of a page on the entry's site, and a password only into a password box; anywhere else it refuses without typing and says where focus was. The user approves in a Daykey panel; typing starts about a second later. The secret is never returned to you. Rule: do not read the field afterwards (no value, page text, DOM or script on the form); continue with the page that follows the submit.",
			InputSchema: object(map[string]any{
				"ref":    ref,
				"field":  map[string]any{"type": "string", "enum": []string{"password", "username", "username_then_password"}, "description": "What to type. username_then_password types the user name, presses Tab, then the password. Default: password."},
				"submit": map[string]any{"type": "boolean", "description": "Press Enter after typing. Default: true, except for field=username (a user-name-only step). Pass false only when more fields must be filled before the form can be sent."},
			}, "ref")},
		{Name: "daykey_run", Title: "Run a command with secrets", Description: "Run a shell command with saved secrets in environment variables, without seeing them. On Windows the command runs in PowerShell (refer to $env:NAME); elsewhere in sh ($NAME). Map each variable to a ref, or to \"\" to use the API key saved under that variable name. Output (stdout and stderr, up to 64 KB each) comes back with every secret replaced by [daykey:NAME]. The user approves the command in a Daykey panel.",
			InputSchema: object(map[string]any{
				"command":     str("The command line to run."),
				"env":         map[string]any{"type": "object", "additionalProperties": map[string]any{"type": "string"}, "description": "Environment variable name → ref (or \"\" to pick the key saved under that name), e.g. {\"OPENAI_API_KEY\": \"\"}."},
				"cwd":         str("Working folder. Default: the folder the agent started in."),
				"timeout_sec": map[string]any{"type": "integer", "minimum": 1, "maximum": 600, "description": "Stop the command after this many seconds. Default: 120."},
			}, "command", "env")},
		{Name: "daykey_copy", Title: "Copy a secret to the clipboard", Description: "Put a saved password or user name on the clipboard so the user (or a paste action) can use it. Cleared after 30 seconds. The secret is not returned to you.",
			InputSchema: object(map[string]any{
				"ref":   ref,
				"field": map[string]any{"type": "string", "enum": []string{"password", "username"}, "description": "Default: password."},
			}, "ref")},
		{Name: "daykey_read", Title: "Read a secret as text", Description: "Return a saved secret as text. Works only for entries the user has opened for reading, asks every time, and marks the entry as exposed, because the secret then stays in this conversation and with the model provider. Prefer daykey_fill, daykey_run or daykey_copy.",
			InputSchema: object(map[string]any{"ref": ref}, "ref")},
		{Name: "daykey_propose", Title: "Ask the user to save a new login", Description: "Ask the user to save a new login or API key in Daykey, for example after signing up somewhere. The user types or generates the secret in Daykey; you get back only its ref.",
			InputSchema: object(map[string]any{
				"kind":     map[string]any{"type": "string", "enum": []string{"login", "apikey"}},
				"title":    str("A name for the entry."),
				"url":      str("The site's address."),
				"username": str("The user name or email."),
				"envName":  str("For an API key: its environment variable name, e.g. OPENAI_API_KEY."),
			})},
	}
}

type caller interface {
	call(op string, args any) (json.RawMessage, error)
}

type server struct {
	out       io.Writer
	mu        sync.Mutex
	app       contextCaller
	runner    func(ctx context.Context, command string, secrets map[string]string, cwd string, timeout time.Duration) runResult
	wg        sync.WaitGroup
	pendingMu sync.Mutex
	pending   map[string]context.CancelFunc
}

func (s *server) send(msg map[string]any) {
	msg["jsonrpc"] = "2.0"
	line, err := json.Marshal(msg)
	if err != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.out.Write(append(line, '\n'))
}

func (s *server) reply(id json.RawMessage, result any) {
	s.send(map[string]any{"id": id, "result": result})
}

func (s *server) fail(id json.RawMessage, code int, message string) {
	s.send(map[string]any{"id": id, "error": rpcError{Code: code, Message: message}})
}

func serveMCP(in io.Reader, out io.Writer, c *client) error {
	s := &server{out: out, app: c, runner: func(ctx context.Context, command string, secrets map[string]string, cwd string, timeout time.Duration) runResult {
		cmd := shellCommand(command)
		cmd.Dir = cwd
		return runMaskedContext(ctx, cmd, secrets, timeout)
	}}
	return s.serve(in)
}

func (s *server) serve(in io.Reader) error {
	reader := bufio.NewReaderSize(in, 1024*1024)
	for {
		line, err := reader.ReadBytes('\n')
		if trimmed := strings.TrimSpace(string(line)); trimmed != "" {
			s.handleLine([]byte(trimmed))
		}
		if err != nil {
			s.cancelCalls("")
			s.wg.Wait()
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
	}
}

func (s *server) cancelCalls(id string) {
	s.pendingMu.Lock()
	defer s.pendingMu.Unlock()
	for key, cancel := range s.pending {
		if id == "" || key == id {
			cancel()
		}
	}
}

func (s *server) handleLine(line []byte) {
	if line[0] == '[' {
		var batch []json.RawMessage
		if json.Unmarshal(line, &batch) != nil {
			s.fail(json.RawMessage("null"), -32700, "Parse error")
			return
		}
		for _, item := range batch {
			s.handleLine(item)
		}
		return
	}
	var msg rpcMessage
	if json.Unmarshal(line, &msg) != nil {
		s.fail(json.RawMessage("null"), -32700, "Parse error")
		return
	}
	if msg.Method == "notifications/cancelled" {
		var p struct {
			ID json.RawMessage `json:"requestId"`
		}
		if json.Unmarshal(msg.Params, &p) == nil && len(p.ID) > 0 {
			s.cancelCalls(string(p.ID))
		}
		return
	}
	if msg.Method == "" || len(msg.ID) == 0 {
		return // a response or a notification: nothing to answer
	}
	switch msg.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		json.Unmarshal(msg.Params, &params)
		chosen := protocolVersions[0]
		for _, v := range protocolVersions {
			if v == params.ProtocolVersion {
				chosen = v
			}
		}
		s.reply(msg.ID, map[string]any{
			"protocolVersion": chosen,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo":      map[string]any{"name": "daykey", "title": "Daykey", "version": version},
			"instructions":    instructions,
		})
	case "ping":
		s.reply(msg.ID, map[string]any{})
	case "tools/list":
		s.reply(msg.ID, map[string]any{"tools": tools()})
	case "tools/call":
		// Calls run side by side: one may wait minutes for the user while another only lists entries.
		id := string(msg.ID)
		s.pendingMu.Lock()
		if s.pending == nil {
			s.pending = make(map[string]context.CancelFunc)
		}
		if s.pending[id] != nil || len(s.pending) >= 64 {
			s.pendingMu.Unlock()
			s.fail(msg.ID, -32000, "Duplicate request or bridge busy")
			return
		}
		ctx, cancel := context.WithCancel(context.Background())
		s.pending[id] = cancel
		s.pendingMu.Unlock()
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			defer cancel()
			result := s.callTool(ctx, msg.Params)
			s.pendingMu.Lock()
			delete(s.pending, id)
			s.pendingMu.Unlock()
			if ctx.Err() == nil {
				s.reply(msg.ID, result)
			}
		}()
	case "resources/list":
		s.reply(msg.ID, map[string]any{"resources": []any{}})
	case "prompts/list":
		s.reply(msg.ID, map[string]any{"prompts": []any{}})
	default:
		s.fail(msg.ID, -32601, "Method not found: "+msg.Method)
	}
}

func toolResult(value any, isError bool) map[string]any {
	text, _ := json.MarshalIndent(value, "", "  ")
	result := map[string]any{"content": []any{map[string]any{"type": "text", "text": string(text)}}, "isError": isError}
	if m, ok := value.(map[string]any); ok && !isError {
		result["structuredContent"] = m
	}
	return result
}

func errorResult(err error) map[string]any {
	var appErr *AppError
	if errors.As(err, &appErr) {
		body := map[string]any{"error": appErr.Code, "message": appErr.Message}
		if len(appErr.Candidates) > 0 {
			body["candidates"] = appErr.Candidates
		}
		return toolResult(body, true)
	}
	return toolResult(map[string]any{"error": "bridge", "message": err.Error()}, true)
}

type contextCaller interface {
	callContext(context.Context, string, any) (json.RawMessage, error)
}

func (s *server) callTool(ctx context.Context, params json.RawMessage) map[string]any {
	var p struct {
		Name      string         `json:"name"`
		Arguments map[string]any `json:"arguments"`
	}
	if err := json.Unmarshal(params, &p); err != nil {
		return errorResult(errors.New("invalid tool call"))
	}
	if p.Arguments == nil {
		p.Arguments = map[string]any{}
	}
	ops := map[string]string{"daykey_status": "status", "daykey_list": "list", "daykey_fill": "fill", "daykey_copy": "copy", "daykey_read": "read", "daykey_propose": "propose"}
	if op, ok := ops[p.Name]; ok {
		raw, err := s.app.callContext(ctx, op, p.Arguments)
		if err != nil {
			return errorResult(err)
		}
		var value map[string]any
		if json.Unmarshal(raw, &value) != nil {
			return toolResult(map[string]any{"result": string(raw)}, false)
		}
		return toolResult(value, false)
	}
	if p.Name == "daykey_run" {
		return s.runTool(ctx, p.Arguments)
	}
	return errorResult(fmt.Errorf("unknown tool %s", p.Name))
}

func (s *server) runTool(ctx context.Context, args map[string]any) map[string]any {
	command, _ := args["command"].(string)
	if strings.TrimSpace(command) == "" {
		return errorResult(errors.New("command is required"))
	}
	env := map[string]string{}
	if raw, ok := args["env"].(map[string]any); ok {
		for name, value := range raw {
			ref, _ := value.(string)
			env[name] = ref
		}
	}
	if len(env) == 0 {
		return errorResult(errors.New("env must name at least one variable, e.g. {\"OPENAI_API_KEY\": \"\"}"))
	}
	cwd, _ := args["cwd"].(string)
	if cwd == "" {
		cwd, _ = os.Getwd()
	}
	if info, err := os.Stat(cwd); err != nil || !info.IsDir() {
		return errorResult(fmt.Errorf("the folder %s does not exist", cwd))
	}
	timeout := 120 * time.Second
	if n, ok := args["timeout_sec"].(float64); ok && n >= 1 {
		if n > 600 {
			n = 600
		}
		timeout = time.Duration(n) * time.Second
	}
	raw, err := s.app.callContext(ctx, "secrets", map[string]any{"env": env, "command": command, "cwd": cwd})
	if err != nil {
		return errorResult(err)
	}
	var answer struct {
		Env map[string]string `json:"env"`
	}
	if err := json.Unmarshal(raw, &answer); err != nil || len(answer.Env) == 0 {
		return errorResult(errors.New("Daykey returned no values"))
	}
	if ctx.Err() != nil {
		return errorResult(ctx.Err())
	}
	result := s.runner(ctx, command, answer.Env, cwd, timeout)
	value := map[string]any{"exitCode": result.ExitCode, "stdout": result.Stdout, "stderr": result.Stderr}
	if result.Truncated {
		value["truncated"] = true
	}
	if result.TimedOut {
		value["timedOut"] = true
	}
	return toolResult(value, false)
}
