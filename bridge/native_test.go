package main

import (
	"bytes"
	"io"
	"testing"
)

func TestNativeFraming(t *testing.T) {
	input := []byte("{\"a\":\"合成\\n\"}\n{\"b\":2}\n")
	var frames, lines bytes.Buffer
	if err := toBrowser(bytes.NewReader(input), &frames); err != nil {
		t.Fatal(err)
	}
	if err := fromBrowser(&frames, &lines); err != io.EOF || !bytes.Equal(input, lines.Bytes()) {
		t.Fatal("framing mismatch")
	}
	for _, raw := range []string{"\xff\xff\xff\xff", "\x04\x00\x00\x00{}", "\x05\x00\x00\x00{}\n{}"} {
		if err := fromBrowser(bytes.NewBufferString(raw), io.Discard); err == nil || err == io.EOF {
			t.Fatal("invalid frame")
		}
	}
}
