package main

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/url"
	"sort"
	"strings"
	"sync"
)

type variant struct {
	text  []byte
	label []byte
}

// masker replaces every secret, and the common ways a program re-encodes one, with [daykey:NAME] as output
// streams through it. The last few bytes are held back until more output arrives, so a secret split across
// two writes is still caught.
type masker struct {
	mu       sync.Mutex
	out      io.Writer
	variants []variant
	hold     int
	buf      []byte
}

func secretVariants(secret string) []string {
	if secret == "" {
		return nil
	}
	quoted, _ := json.Marshal(secret)
	forms := []string{
		secret,
		base64.StdEncoding.EncodeToString([]byte(secret)),
		base64.RawStdEncoding.EncodeToString([]byte(secret)),
		base64.URLEncoding.EncodeToString([]byte(secret)),
		base64.RawURLEncoding.EncodeToString([]byte(secret)),
		url.QueryEscape(secret),
		url.PathEscape(secret),
		string(quoted[1 : len(quoted)-1]),
		hex.EncodeToString([]byte(secret)),
		strings.ToUpper(hex.EncodeToString([]byte(secret))),
	}
	seen := map[string]bool{}
	var out []string
	for _, form := range forms {
		if form != "" && !seen[form] {
			seen[form] = true
			out = append(out, form)
		}
	}
	return out
}

func newMasker(out io.Writer, secrets map[string]string) *masker {
	m := &masker{out: out}
	for name, secret := range secrets {
		for _, form := range secretVariants(secret) {
			m.variants = append(m.variants, variant{text: []byte(form), label: []byte("[daykey:" + name + "]")})
		}
	}
	// Longest first, so a base64 form is replaced whole before a shorter form inside it.
	sort.Slice(m.variants, func(i, j int) bool { return len(m.variants[i].text) > len(m.variants[j].text) })
	for _, v := range m.variants {
		if len(v.text)-1 > m.hold {
			m.hold = len(v.text) - 1
		}
	}
	return m
}

func (m *masker) replace(data []byte) []byte {
	for _, v := range m.variants {
		if bytes.Contains(data, v.text) {
			data = bytes.ReplaceAll(data, v.text, v.label)
		}
	}
	return data
}

func (m *masker) Write(p []byte) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.buf = m.replace(append(m.buf, p...))
	if len(m.buf) > m.hold {
		cut := len(m.buf) - m.hold
		if _, err := m.out.Write(m.buf[:cut]); err != nil {
			return 0, err
		}
		m.buf = append([]byte(nil), m.buf[cut:]...)
	}
	return len(p), nil
}

// Flush writes what was held back. A held-back tail that is the start of a secret is masked too, since the rest
// of it will never arrive.
func (m *masker) Flush() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	tail := m.replace(m.buf)
	m.buf = nil
	for _, v := range m.variants {
		for n := len(v.text) - 1; n >= 4; n-- {
			if n <= len(tail) && bytes.HasSuffix(tail, v.text[:n]) {
				tail = append(tail[:len(tail)-n], v.label...)
				break
			}
		}
	}
	_, err := m.out.Write(tail)
	return err
}

// capped keeps the first `limit` bytes written to it and counts the rest.
type capped struct {
	mu      sync.Mutex
	buf     bytes.Buffer
	limit   int
	dropped int
}

func (c *capped) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	room := c.limit - c.buf.Len()
	if room > 0 {
		if len(p) <= room {
			c.buf.Write(p)
		} else {
			c.buf.Write(p[:room])
			c.dropped += len(p) - room
		}
	} else {
		c.dropped += len(p)
	}
	return len(p), nil
}

func (c *capped) String() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return strings.ToValidUTF8(c.buf.String(), "�")
}
