// daykey-bridge connects agents to the Daykey app on this PC.
//
//	daykey-bridge mcp claude|codex|gemini   MCP server on stdin/stdout, started by the agent
//	daykey-bridge run -e NAME[=ref] -- cmd  runs cmd with secrets in its environment, output masked
//	daykey-bridge do AGENT VERB [key=value] one request, then exits: what an agent with the Daykey skill uses
//	daykey-bridge status                    prints whether Daykey is running and unlocked
//	daykey-bridge focus [SECONDS]           prints the focused control and its page address, types nothing
//
// The bridge holds no secrets of its own. It forwards each request to the app over a local pipe with the token
// from bridge.json; the app asks the user, and only then types, copies or hands over a secret for a command.
package main

import (
	"fmt"
	"os"
)

var version = "0.4.0"

func usage() {
	fmt.Fprintln(os.Stderr, `Daykey bridge `+version+`

  daykey-bridge mcp claude|codex|gemini
  daykey-bridge run [-e NAME[=ref]]... [--cwd DIR] -- COMMAND [ARGS...]
  daykey-bridge do claude|codex|gemini VERB [key=value ...]
  daykey-bridge status
  daykey-bridge focus [SECONDS]
  daykey-bridge version`)
}

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	switch os.Args[1] {
	case extensionOrigin:
		if nativeHost(os.Stdin, os.Stdout) != nil {
			os.Exit(1)
		}
	case "mcp":
		agent := "claude"
		if len(os.Args) > 2 {
			agent = os.Args[2]
		}
		if !validAgent(agent) {
			fmt.Fprintln(os.Stderr, "unknown agent:", agent)
			os.Exit(2)
		}
		if err := serveMCP(os.Stdin, os.Stdout, newClient(agent)); err != nil {
			fmt.Fprintln(os.Stderr, "daykey-bridge:", err)
			os.Exit(1)
		}
	case "run":
		os.Exit(runCLI("cli", os.Args[2:]))
	case "do":
		os.Exit(doCLI(os.Args[2:], os.Stdout, os.Stderr))
	case "status":
		os.Exit(statusCLI())
	case "type":
		// Used by the Daykey app itself: types the job read from stdin into the focused window.
		os.Exit(typeCLI())
	case "focus":
		// Shows what Daykey sees before typing: the focused control and the page around it. Types nothing.
		os.Exit(focusCLI(os.Args[2:]))
	case "nav":
		// Used by the Daykey app itself: sends a browser window it just opened to one of the browser's own pages.
		os.Exit(navCLI())
	case "clip":
		// Used by the Daykey app itself: clipboard text kept out of Windows clipboard history.
		os.Exit(clipCLI())
	case "version", "--version", "-v":
		fmt.Println(version)
	default:
		usage()
		os.Exit(2)
	}
}

func validAgent(agent string) bool {
	switch agent {
	case "claude", "codex", "gemini":
		return true
	}
	return false
}
