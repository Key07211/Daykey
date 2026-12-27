package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
)

// 按需连接: `daykey-bridge do <agent> <verb> [key=value ...]` is the same set of requests as the MCP tools, as one
// short-lived process per request. Nothing runs between requests, so an agent that only has the Daykey skill holds
// no process, no pipe and no tool descriptions until it actually needs a secret.
//
//	daykey-bridge do claude list query=github
//	daykey-bridge do claude fill ref=e_ab12cd
//	daykey-bridge do codex run -e OPENAI_API_KEY -- python app.py
type doVerb struct {
	op    string
	keys  map[string]string // key → "string" | "bool"
	first string            // bare words go to this key
	need  []string
}

var doVerbs = map[string]doVerb{
	"status":  {op: "status", keys: map[string]string{}},
	"list":    {op: "list", keys: map[string]string{"query": "string", "kind": "string"}, first: "query"},
	"fill":    {op: "fill", keys: map[string]string{"ref": "string", "field": "string", "submit": "bool"}, first: "ref", need: []string{"ref"}},
	"copy":    {op: "copy", keys: map[string]string{"ref": "string", "field": "string"}, first: "ref", need: []string{"ref"}},
	"read":    {op: "read", keys: map[string]string{"ref": "string"}, first: "ref", need: []string{"ref"}},
	"propose": {op: "propose", keys: map[string]string{"kind": "string", "title": "string", "url": "string", "username": "string", "envName": "string"}},
}

const doUsage = `usage: daykey-bridge do claude|codex|gemini VERB [key=value ...]

  status
  list [query=WORDS] [kind=login|apikey|note]
  fill ref=REF [field=browser|password|username|username_then_password] [submit=false]
  copy ref=REF [field=password|username]
  read ref=REF
  propose [kind=login|apikey] [title=...] [url=...] [username=...] [envName=...]
  run -e NAME[=REF] [-e ...] [--cwd DIR] -- COMMAND [ARGS...]`

func parseDoArgs(verb doVerb, args []string) (map[string]any, error) {
	out := map[string]any{}
	var bare []string
	for _, arg := range args {
		name, value, found := strings.Cut(arg, "=")
		kind, known := verb.keys[name]
		if !found || !known {
			if verb.first == "" {
				return nil, fmt.Errorf("unknown argument %q", arg)
			}
			bare = append(bare, arg)
			continue
		}
		if kind == "bool" {
			switch strings.ToLower(value) {
			case "true", "yes", "1":
				out[name] = true
			case "false", "no", "0":
				out[name] = false
			default:
				return nil, fmt.Errorf("%s must be true or false", name)
			}
			continue
		}
		out[name] = value
	}
	if len(bare) > 0 {
		if _, set := out[verb.first]; set {
			return nil, fmt.Errorf("unknown argument %q", bare[0])
		}
		out[verb.first] = strings.Join(bare, " ")
	}
	for _, name := range verb.need {
		if text, _ := out[name].(string); strings.TrimSpace(text) == "" {
			return nil, fmt.Errorf("%s is required", name)
		}
	}
	return out, nil
}

func doError(errOut io.Writer, err error) int {
	body := map[string]any{"error": "bridge", "message": err.Error()}
	var appErr *AppError
	if errors.As(err, &appErr) {
		body = map[string]any{"error": appErr.Code, "message": appErr.Message}
		if len(appErr.Candidates) > 0 {
			body["candidates"] = appErr.Candidates
		}
	}
	text, _ := json.MarshalIndent(body, "", "  ")
	fmt.Fprintln(errOut, string(text))
	return 1
}

// doRequest handles every verb but run. The answer goes to out as JSON; an error to errOut with exit code 1.
func doRequest(c caller, verbName string, args []string, out, errOut io.Writer) int {
	verb, ok := doVerbs[verbName]
	if !ok {
		fmt.Fprintln(errOut, doUsage)
		return 2
	}
	parsed, err := parseDoArgs(verb, args)
	if err != nil {
		fmt.Fprintln(errOut, "daykey:", err)
		fmt.Fprintln(errOut, doUsage)
		return 2
	}
	raw, err := c.call(verb.op, parsed)
	if err != nil {
		return doError(errOut, err)
	}
	var value any
	if json.Unmarshal(raw, &value) != nil {
		fmt.Fprintln(out, string(raw))
		return 0
	}
	text, _ := json.MarshalIndent(value, "", "  ")
	fmt.Fprintln(out, string(text))
	return 0
}

func doCLI(args []string, out, errOut io.Writer) int {
	if len(args) < 2 || !validAgent(args[0]) {
		fmt.Fprintln(errOut, doUsage)
		return 2
	}
	agent, verb, rest := args[0], args[1], args[2:]
	if verb == "run" {
		return runCLI(agent, rest)
	}
	return doRequest(newClient(agent), verb, rest, out, errOut)
}
