package main

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"time"
)

const extensionOrigin = "chrome-extension://jjenhbbblkpamdaloiddeahcbamobldg/"
const maxNative = 128 * 1024

// Native Messaging is a separate duplex channel. It cannot dispatch MCP
// verbs or request the agent pipe token. Pairing is checked by the desktop.
func nativeHost(in io.Reader, out io.Writer) error {
	// Browser launches always use the adjacent discovery file, never agent config.
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(exe), "browser.json"))
	if err != nil {
		return err
	}
	var cfg struct{ Pipe string }
	if json.Unmarshal(raw, &cfg) != nil || cfg.Pipe == "" {
		return errors.New("no browser pipe")
	}
	conn, err := dialNative(cfg.Pipe, 2*time.Second)
	if err != nil {
		return err
	}
	defer conn.Close()
	done := make(chan error, 2)
	go func() { done <- fromBrowser(in, conn) }()
	go func() { done <- toBrowser(conn, out) }()
	return <-done
}

func fromBrowser(in io.Reader, out io.Writer) error {
	for {
		var size uint32
		if err := binary.Read(in, binary.LittleEndian, &size); err != nil {
			return err
		}
		if size == 0 || size > maxNative {
			return errors.New("bad frame size")
		}
		frame := make([]byte, size)
		if _, err := io.ReadFull(in, frame); err != nil {
			return err
		}
		// Re-encode only JSON objects; embedded whitespace cannot create a second request.
		var value map[string]json.RawMessage
		if err := json.Unmarshal(frame, &value); err != nil || value == nil {
			return errors.New("invalid native message")
		}
		if err := json.NewEncoder(out).Encode(value); err != nil {
			return err
		}
	}
}

func toBrowser(in io.Reader, out io.Writer) error {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 4096), maxNative)
	for scanner.Scan() {
		frame := scanner.Bytes()
		if !json.Valid(frame) {
			return errors.New("invalid app message")
		}
		if err := binary.Write(out, binary.LittleEndian, uint32(len(frame))); err != nil {
			return err
		}
		if _, err := out.Write(frame); err != nil {
			return err
		}
	}
	return scanner.Err()
}
