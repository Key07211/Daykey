package main

import (
	"net/url"
	"strings"
)

// focusInfo is what UI Automation says about the control that has keyboard focus: its kind, whether it is a
// password box, which process owns it, and the address of the web page around it (empty outside a page).
type focusInfo struct {
	OK       bool   `json:"ok"`
	Error    string `json:"error,omitempty"`
	Kind     string `json:"kind"`
	Password bool   `json:"password"`
	PID      uint32 `json:"pid"`
	URL      string `json:"url"`
}

// typePart is one value to type. Password parts go only into a password box.
type typePart struct {
	Text     string `json:"text"`
	Password bool   `json:"password"`
}

// typeJob arrives on stdin from the Daykey app. Site is the entry's site as Daykey keys it (the registrable name,
// such as example.com or the-internet.herokuapp.com); empty when the entry has no address. Secure is true when
// the entry's address is https (or has no scheme), so a plain-http page of the same site is refused.
type typeJob struct {
	Parts   []typePart `json:"parts"`
	Submit  bool       `json:"submit"`
	Exclude []uint32   `json:"exclude"`
	Site    string     `json:"site"`
	Secure  bool       `json:"secure"`
}

// refusal is why nothing (more) was typed. Code is the first word the app reads; Detail says where focus was.
type refusal struct {
	Code   string
	Detail string
}

func (r *refusal) Error() string {
	if r.Detail == "" {
		return r.Code
	}
	return r.Code + " " + r.Detail
}

// hostMatches: the page's host is the entry's site or one of its subdomains (accounts.google.com for google.com).
func hostMatches(host, site string) bool {
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	site = strings.TrimSuffix(strings.ToLower(site), ".")
	if host == "" || site == "" {
		return false
	}
	return host == site || strings.HasSuffix(host, "."+site)
}

// checkTarget decides whether part may be typed where focus is now. It refuses unless focus is on a text field
// that is not one of Daykey's own windows; for an entry with an address, the field must sit in a web page of the
// same site; a password goes only into a password box.
func checkTarget(info focusInfo, job typeJob, part typePart) *refusal {
	if !info.OK {
		return &refusal{Code: "no-focus-info", Detail: info.Error}
	}
	for _, excluded := range job.Exclude {
		if info.PID == excluded {
			return &refusal{Code: "focus-daykey"}
		}
	}
	if info.Kind != "edit" && info.Kind != "combobox" {
		return &refusal{Code: "not-a-field", Detail: "kind=" + info.Kind}
	}
	if job.Site != "" {
		if info.URL == "" {
			return &refusal{Code: "no-page"}
		}
		page, err := url.Parse(info.URL)
		if err != nil || (page.Scheme != "https" && page.Scheme != "http") || page.Hostname() == "" {
			return &refusal{Code: "no-page", Detail: "scheme=" + safeScheme(info.URL)}
		}
		if !hostMatches(page.Hostname(), job.Site) {
			return &refusal{Code: "wrong-site", Detail: "host=" + strings.ToLower(page.Hostname())}
		}
		if job.Secure && page.Scheme != "https" {
			return &refusal{Code: "not-secure", Detail: "host=" + strings.ToLower(page.Hostname())}
		}
	}
	if part.Password && !info.Password {
		return &refusal{Code: "not-password"}
	}
	return nil
}

// safeScheme names the kind of address without repeating it (a local file path could be private).
func safeScheme(address string) string {
	if i := strings.Index(address, ":"); i > 0 && i < 20 {
		return strings.ToLower(address[:i])
	}
	return "none"
}

// kindOf maps a UI Automation control type name ("ControlType.Edit") to a short word.
func kindOf(programmatic string) string {
	name := strings.TrimPrefix(programmatic, "ControlType.")
	if name == "" {
		return "none"
	}
	return strings.ToLower(name)
}
