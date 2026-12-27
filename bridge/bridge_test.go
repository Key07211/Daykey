package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestMaskerCatchesSplitWritesAndEncodings(t *testing.T) {
	var out bytes.Buffer
	m := newMasker(&out, map[string]string{"API_KEY": "sk-ant-SECRET/+=value"})
	chunks := []string{"key is sk-ant-SEC", "RET/+=value and ", "b64 c2stYW50LVNFQ1JFVC8rPXZhbHVl url sk-ant-SECRET%2F%2B%3Dvalue end sk-ant-SE"}
	for _, chunk := range chunks {
		for i := 0; i < len(chunk); i += 3 {
			end := i + 3
			if end > len(chunk) {
				end = len(chunk)
			}
			m.Write([]byte(chunk[i:end]))
		}
	}
	m.Flush()
	got := out.String()
	if strings.Contains(got, "SECRET") || strings.Contains(got, "c2stYW50") {
		t.Fatalf("secret leaked: %q", got)
	}
	if strings.Count(got, "[daykey:API_KEY]") != 4 {
		t.Fatalf("expected 4 masks, got %q", got)
	}
	if !strings.HasPrefix(got, "key is [daykey:API_KEY] and b64 ") {
		t.Fatalf("unexpected text: %q", got)
	}
}

func TestCappedKeepsTheStart(t *testing.T) {
	c := &capped{limit: 5}
	c.Write([]byte("abc"))
	c.Write([]byte("defgh"))
	if c.String() != "abcde" || c.dropped != 3 {
		t.Fatalf("got %q dropped %d", c.String(), c.dropped)
	}
}

func TestWithEnvReplacesNames(t *testing.T) {
	env := withEnv([]string{"PATH=/bin", "OPENAI_API_KEY=old"}, map[string]string{"OPENAI_API_KEY": "new"})
	joined := strings.Join(env, ";")
	if strings.Contains(joined, "old") || !strings.Contains(joined, "OPENAI_API_KEY=new") || !strings.Contains(joined, "PATH=/bin") {
		t.Fatalf("got %v", env)
	}
}

func TestRunMaskedRealCommand(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses /bin/sh")
	}
	cmd := shellCommand(`echo "token=$TOKEN"; printf %s "$TOKEN" | base64; echo oops >&2; exit 3`)
	result := runMasked(cmd, map[string]string{"TOKEN": "hunter2-token-value"}, 10*time.Second)
	if result.ExitCode != 3 {
		t.Fatalf("exit code %d", result.ExitCode)
	}
	if strings.Contains(result.Stdout, "hunter2") || strings.Contains(result.Stdout, "aHVudGVy") {
		t.Fatalf("leak: %q", result.Stdout)
	}
	if !strings.Contains(result.Stdout, "token=[daykey:TOKEN]") || strings.TrimSpace(result.Stderr) != "oops" {
		t.Fatalf("stdout %q stderr %q", result.Stdout, result.Stderr)
	}
	slow := runMasked(shellCommand("sleep 5"), map[string]string{"T": "x"}, 200*time.Millisecond)
	if !slow.TimedOut {
		t.Fatal("expected a timeout")
	}
}

type fakeApp struct {
	mu    sync.Mutex
	calls []string
}

func (f *fakeApp) callContext(ctx context.Context, op string, args any) (json.RawMessage, error) {
	f.mu.Lock()
	f.calls = append(f.calls, op)
	f.mu.Unlock()
	switch op {
	case "list":
		return json.RawMessage(`{"entries":[{"ref":"k_abcdef123456","title":"GitHub"}],"more":0}`), nil
	case "secrets":
		return json.RawMessage(`{"env":{"OPENAI_API_KEY":"sk-proj-zzz"}}`), nil
	case "fill":
		return nil, &AppError{Code: "denied", Message: "The user declined this request."}
	}
	return json.RawMessage(`{}`), nil
}

func runSession(t *testing.T, app contextCaller, lines ...string) []map[string]any {
	t.Helper()
	var out bytes.Buffer
	s := &server{out: &out, app: app, runner: func(ctx context.Context, command string, secrets map[string]string, cwd string, timeout time.Duration) runResult {
		return runResult{ExitCode: 0, Stdout: maskString("ran with "+secrets["OPENAI_API_KEY"], secrets)}
	}}
	// Keep stdin open until the calls under test have completed. EOF cancels active MCP calls.
	for _, line := range lines {
		s.handleLine([]byte(line))
	}
	s.wg.Wait()
	var replies []map[string]any
	scanner := bufio.NewScanner(&out)
	for scanner.Scan() {
		var msg map[string]any
		if err := json.Unmarshal(scanner.Bytes(), &msg); err != nil {
			t.Fatalf("bad line %q", scanner.Text())
		}
		replies = append(replies, msg)
	}
	return replies
}

func byID(replies []map[string]any, id float64) map[string]any {
	for _, r := range replies {
		if r["id"] == id {
			return r
		}
	}
	return nil
}

func TestMCPSession(t *testing.T) {
	app := &fakeApp{}
	replies := runSession(t, app,
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"daykey_list","arguments":{"query":"git"}}}`,
		`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"daykey_fill","arguments":{"ref":"k_abcdef123456"}}}`,
		`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"daykey_run","arguments":{"command":"python x.py","env":{"OPENAI_API_KEY":""}}}}`,
		`{"jsonrpc":"2.0","id":6,"method":"nope"}`,
		`not json`,
	)
	init := byID(replies, 1)["result"].(map[string]any)
	if init["protocolVersion"] != "2025-06-18" {
		t.Fatalf("version %v", init["protocolVersion"])
	}
	list := byID(replies, 2)["result"].(map[string]any)["tools"].([]any)
	if len(list) != 7 {
		t.Fatalf("tools: %d", len(list))
	}
	found := byID(replies, 3)["result"].(map[string]any)
	if found["isError"] != false || !strings.Contains(found["content"].([]any)[0].(map[string]any)["text"].(string), "GitHub") {
		t.Fatalf("list result %v", found)
	}
	denied := byID(replies, 4)["result"].(map[string]any)
	if denied["isError"] != true || !strings.Contains(denied["content"].([]any)[0].(map[string]any)["text"].(string), "denied") {
		t.Fatalf("fill result %v", denied)
	}
	ran := byID(replies, 5)["result"].(map[string]any)
	text := ran["content"].([]any)[0].(map[string]any)["text"].(string)
	if strings.Contains(text, "sk-proj-zzz") || !strings.Contains(text, "[daykey:OPENAI_API_KEY]") {
		t.Fatalf("run result %q", text)
	}
	if byID(replies, 6)["error"].(map[string]any)["code"].(float64) != -32601 {
		t.Fatal("unknown method")
	}
	unknownVersion := runSession(t, app, `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"1999-01-01"}}`)
	if unknownVersion[0]["result"].(map[string]any)["protocolVersion"] != protocolVersions[0] {
		t.Fatal("fallback version")
	}
}

// The client talks to a socket that behaves like the app's pipe server.
func TestClientAgainstSocket(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix socket")
	}
	dir := t.TempDir()
	sock := filepath.Join(dir, "d.sock")
	listener, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				line, _ := bufio.NewReader(conn).ReadBytes('\n')
				var req map[string]any
				json.Unmarshal(line, &req)
				if req["token"] != "tok" {
					conn.Write([]byte(`{"ok":false,"error":{"code":"unauthorized","message":"bad token"}}` + "\n"))
					return
				}
				reply, _ := json.Marshal(map[string]any{"ok": true, "result": map[string]any{"agent": req["agent"], "op": req["op"]}})
				conn.Write(append(reply, '\n'))
			}(conn)
		}
	}()
	cfg := filepath.Join(dir, "bridge.json")
	os.WriteFile(cfg, []byte(`{"pipe":"`+sock+`","token":"tok","appPath":""}`), 0o600)
	c := &client{agent: "codex", configPath: cfg, timeout: 5 * time.Second, launchWait: time.Second}
	raw, err := c.call("status", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != `{"agent":"codex","op":"status"}` {
		t.Fatalf("got %s", raw)
	}
	os.WriteFile(cfg, []byte(`{"pipe":"`+sock+`","token":"other","appPath":""}`), 0o600)
	if _, err := c.call("status", nil); err == nil || err.(*AppError).Code != "unauthorized" {
		t.Fatalf("expected unauthorized, got %v", err)
	}
	os.WriteFile(cfg, []byte(`{"pipe":"`+filepath.Join(dir, "gone.sock")+`","token":"tok","appPath":""}`), 0o600)
	if _, err := c.call("status", nil); err != errNotRunning {
		t.Fatalf("expected not running, got %v", err)
	}
}

type doCall struct {
	op   string
	args map[string]any
}

type doApp struct{ calls []doCall }

func (f *doApp) call(op string, args any) (json.RawMessage, error) {
	parsed, _ := args.(map[string]any)
	f.calls = append(f.calls, doCall{op, parsed})
	switch op {
	case "list":
		return json.RawMessage(`{"entries":[{"ref":"e_1","title":"My bank"}],"more":0}`), nil
	case "read":
		return nil, &AppError{Code: "not-readable", Message: "The user has not opened this entry for reading."}
	}
	return json.RawMessage(`{"typed":"password","submitted":false}`), nil
}

func TestDoRequests(t *testing.T) {
	app := &doApp{}
	var out, errOut bytes.Buffer
	if code := doRequest(app, "list", []string{"my", "bank", "kind=login"}, &out, &errOut); code != 0 {
		t.Fatalf("list exit %d: %s", code, errOut.String())
	}
	if !strings.Contains(out.String(), `"ref": "e_1"`) {
		t.Fatalf("list output: %q", out.String())
	}
	if got := app.calls[0]; got.op != "list" || got.args["query"] != "my bank" || got.args["kind"] != "login" {
		t.Fatalf("list went out as %v", got)
	}
	if code := doRequest(app, "fill", []string{"ref=e_1", "submit=false"}, &out, &errOut); code != 0 {
		t.Fatalf("fill exit %d: %s", code, errOut.String())
	}
	if got := app.calls[1]; got.op != "fill" || got.args["ref"] != "e_1" || got.args["submit"] != false {
		t.Fatalf("fill went out as %v", got)
	}
	// A missing ref, a bad value, an unknown verb and an unknown argument never reach the app.
	before := len(app.calls)
	for _, bad := range [][]string{{"fill"}, {"fill", "submit=maybe", "ref=e_1"}, {"steal", "ref=e_1"}, {"status", "x=1"}, {"copy", "ref=e_1", "extra"}} {
		if code := doRequest(app, bad[0], bad[1:], &out, &errOut); code != 2 {
			t.Fatalf("%v: exit %d", bad, code)
		}
	}
	if len(app.calls) != before {
		t.Fatalf("a refused request reached the app")
	}
	// An error from the app comes back as JSON on stderr with exit code 1.
	errOut.Reset()
	if code := doRequest(app, "read", []string{"e_closed"}, &out, &errOut); code != 1 || !strings.Contains(errOut.String(), `"error": "not-readable"`) {
		t.Fatalf("read: exit %d, %q", code, errOut.String())
	}
}

func TestCheckTargetRefusesWrongPlaces(t *testing.T) {
	job := typeJob{Site: "the-internet.herokuapp.com", Secure: true, Exclude: []uint32{7}}
	user := typePart{Text: "tomsmith"}
	secret := typePart{Text: "pw", Password: true}
	page := "https://the-internet.herokuapp.com/login"
	field := func(kind string, password bool, url string) focusInfo {
		return focusInfo{OK: true, Kind: kind, Password: password, PID: 40, URL: url}
	}
	cases := []struct {
		name string
		info focusInfo
		part typePart
		want string
	}{
		{"user name box on the site", field("edit", false, page), user, ""},
		{"password box on the site", field("edit", true, page), secret, ""},
		{"subdomain of the site", field("edit", true, "https://login.the-internet.herokuapp.com/x"), secret, ""},
		{"combo box user name", field("combobox", false, page), user, ""},
		{"chat box of another site", field("edit", false, "https://claude.ai/chat/1"), user, "wrong-site"},
		{"look-alike host", field("edit", true, "https://the-internet.herokuapp.com.evil.test/login"), secret, "wrong-site"},
		{"other customer of the same host", field("edit", true, "https://other.herokuapp.com/login"), secret, "wrong-site"},
		{"field outside any page", field("edit", false, ""), user, "no-page"},
		{"local file page", field("edit", true, "file:///C:/x.html"), secret, "no-page"},
		{"plain http page", field("edit", true, "http://the-internet.herokuapp.com/login"), secret, "not-secure"},
		{"password into a text box", field("edit", false, page), secret, "not-password"},
		{"a button", field("button", false, page), user, "not-a-field"},
		{"a document", field("document", false, page), user, "not-a-field"},
		{"Daykey itself", focusInfo{OK: true, Kind: "edit", PID: 7}, user, "focus-daykey"},
		{"no answer", focusInfo{Error: "x"}, user, "no-focus-info"},
	}
	for _, c := range cases {
		got := checkTarget(c.info, job, c.part)
		code := ""
		if got != nil {
			code = got.Code
		}
		if code != c.want {
			t.Errorf("%s: got %q want %q", c.name, code, c.want)
		}
	}
	// An entry without an address checks the field only.
	bare := typeJob{}
	if r := checkTarget(field("edit", true, ""), bare, secret); r != nil {
		t.Errorf("entry without address: %v", r)
	}
	if r := checkTarget(field("edit", false, ""), bare, secret); r == nil || r.Code != "not-password" {
		t.Errorf("entry without address, text box: %v", r)
	}
	// http entries may fill http pages.
	plain := typeJob{Site: "127.0.0.1"}
	if r := checkTarget(field("edit", true, "http://127.0.0.1:8123/login"), plain, secret); r != nil {
		t.Errorf("http entry: %v", r)
	}
	// The refusal never repeats the page path.
	if r := checkTarget(field("edit", false, "https://claude.ai/chat/secret-id"), job, user); strings.Contains(r.Error(), "secret-id") {
		t.Errorf("refusal leaks the path: %v", r)
	}
}
