//go:build windows

package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"
)

var (
	user32                       = syscall.NewLazyDLL("user32.dll")
	kernel32                     = syscall.NewLazyDLL("kernel32.dll")
	procSendInput                = user32.NewProc("SendInput")
	procGetForegroundWindow      = user32.NewProc("GetForegroundWindow")
	procGetWindowThreadProcessID = user32.NewProc("GetWindowThreadProcessId")
	procOpenClipboard            = user32.NewProc("OpenClipboard")
	procCloseClipboard           = user32.NewProc("CloseClipboard")
	procEmptyClipboard           = user32.NewProc("EmptyClipboard")
	procSetClipboardData         = user32.NewProc("SetClipboardData")
	procRegisterClipboardFormat  = user32.NewProc("RegisterClipboardFormatW")
	procGlobalAlloc              = kernel32.NewProc("GlobalAlloc")
	procGlobalLock               = kernel32.NewProc("GlobalLock")
	procGlobalUnlock             = kernel32.NewProc("GlobalUnlock")
	procGlobalFree               = kernel32.NewProc("GlobalFree")
	procMoveMemory               = kernel32.NewProc("RtlMoveMemory")
	procGetWindowTextW           = user32.NewProc("GetWindowTextW")
	procOpenProcess              = kernel32.NewProc("OpenProcess")
	procCloseHandle              = kernel32.NewProc("CloseHandle")
	procQueryFullProcessImageNam = kernel32.NewProc("QueryFullProcessImageNameW")
)

const (
	inputKeyboard   = 1
	keyeventfKeyUp  = 0x0002
	keyeventfUnicod = 0x0004
	vkTab           = 0x09
	vkReturn        = 0x0D
	vkControl       = 0x11
	vkDelete        = 0x2E
	vkL             = 0x4C
	processQueryLim = 0x1000
	cfUnicodeText   = 13
	gmemMoveable    = 0x0002
)

type keyboardInput struct {
	wVk         uint16
	wScan       uint16
	dwFlags     uint32
	time        uint32
	dwExtraInfo uintptr
}

// INPUT is 40 bytes on 64-bit Windows: the union is as large as MOUSEINPUT.
type input struct {
	inputType uint32
	ki        keyboardInput
	_         [8]byte
}

func send(inputs []input) error {
	n, _, err := procSendInput.Call(uintptr(len(inputs)), uintptr(unsafe.Pointer(&inputs[0])), unsafe.Sizeof(inputs[0]))
	if int(n) != len(inputs) {
		return fmt.Errorf("SendInput was blocked: %v", err)
	}
	return nil
}

func key(vk uint16) []input {
	return []input{
		{inputType: inputKeyboard, ki: keyboardInput{wVk: vk}},
		{inputType: inputKeyboard, ki: keyboardInput{wVk: vk, dwFlags: keyeventfKeyUp}},
	}
}

func unicodeText(text string) error {
	for _, unit := range utf16.Encode([]rune(text)) {
		err := send([]input{
			{inputType: inputKeyboard, ki: keyboardInput{wScan: unit, dwFlags: keyeventfUnicod}},
			{inputType: inputKeyboard, ki: keyboardInput{wScan: unit, dwFlags: keyeventfUnicod | keyeventfKeyUp}},
		})
		if err != nil {
			return err
		}
		time.Sleep(4 * time.Millisecond)
	}
	return nil
}

func foregroundPID() (uint32, bool) {
	hwnd, _, _ := procGetForegroundWindow.Call()
	if hwnd == 0 {
		return 0, false
	}
	var pid uint32
	procGetWindowThreadProcessID.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
	return pid, true
}

type typeJob struct {
	Parts   []string `json:"parts"`
	Submit  bool     `json:"submit"`
	Exclude []uint32 `json:"exclude"`
}

// typeCLI types the parts (Tab between them) into the window that has focus, unless that window is Daykey's.
// The job arrives on stdin so the secret is never on a command line.
func typeCLI() int {
	var job typeJob
	if err := json.NewDecoder(os.Stdin).Decode(&job); err != nil || len(job.Parts) == 0 {
		fmt.Fprintln(os.Stderr, "bad-job")
		return 2
	}
	pid, ok := foregroundPID()
	if !ok {
		fmt.Fprintln(os.Stderr, "no-focus")
		return 3
	}
	for _, excluded := range job.Exclude {
		if pid == excluded {
			fmt.Fprintln(os.Stderr, "focus-daykey")
			return 3
		}
	}
	for i, part := range job.Parts {
		if i > 0 {
			if err := send(key(vkTab)); err != nil {
				fmt.Fprintln(os.Stderr, "blocked")
				return 4
			}
			time.Sleep(30 * time.Millisecond)
		}
		if err := unicodeText(part); err != nil {
			fmt.Fprintln(os.Stderr, "blocked")
			return 4
		}
	}
	if job.Submit {
		time.Sleep(30 * time.Millisecond)
		send(key(vkReturn))
	}
	return 0
}

func setClipboard(format uintptr, data []byte) error {
	handle, _, err := procGlobalAlloc.Call(gmemMoveable, uintptr(len(data)))
	if handle == 0 {
		return err
	}
	pointer, _, err := procGlobalLock.Call(handle)
	if pointer == 0 {
		procGlobalFree.Call(handle)
		return err
	}
	procMoveMemory.Call(pointer, uintptr(unsafe.Pointer(&data[0])), uintptr(len(data)))
	procGlobalUnlock.Call(handle)
	if r, _, err := procSetClipboardData.Call(format, handle); r == 0 {
		procGlobalFree.Call(handle)
		return err
	}
	return nil
}

func registerFormat(name string) uintptr {
	p, _ := syscall.UTF16PtrFromString(name)
	format, _, _ := procRegisterClipboardFormat.Call(uintptr(unsafe.Pointer(p)))
	return format
}

// clipCLI puts text on the clipboard marked so that Windows keeps it out of clipboard history (Win+V) and
// cloud clipboard sync.
func clipCLI() int {
	var job struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(os.Stdin).Decode(&job); err != nil {
		return 2
	}
	opened := false
	for i := 0; i < 20; i++ {
		if r, _, _ := procOpenClipboard.Call(0); r != 0 {
			opened = true
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if !opened {
		fmt.Fprintln(os.Stderr, "clipboard-busy")
		return 3
	}
	defer procCloseClipboard.Call()
	procEmptyClipboard.Call()
	units := utf16.Encode([]rune(job.Text + "\x00"))
	text := unsafe.Slice((*byte)(unsafe.Pointer(&units[0])), len(units)*2)
	if err := setClipboard(cfUnicodeText, text); err != nil {
		fmt.Fprintln(os.Stderr, "clipboard-failed")
		return 4
	}
	zero := []byte{0, 0, 0, 0}
	setClipboard(registerFormat("ExcludeClipboardContentFromMonitorProcessing"), zero)
	setClipboard(registerFormat("CanIncludeInClipboardHistory"), zero)
	setClipboard(registerFormat("CanUploadToCloudClipboard"), zero)
	return 0
}

// foregroundWindow returns the title of the window that has focus and the file name of the program that owns it.
func foregroundWindow() (title, exe string, ok bool) {
	hwnd, _, _ := procGetForegroundWindow.Call()
	if hwnd == 0 {
		return "", "", false
	}
	buffer := make([]uint16, 512)
	n, _, _ := procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)))
	title = syscall.UTF16ToString(buffer[:n])
	var pid uint32
	procGetWindowThreadProcessID.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
	if handle, _, _ := procOpenProcess.Call(processQueryLim, 0, uintptr(pid)); handle != 0 {
		defer procCloseHandle.Call(handle)
		image := make([]uint16, 1024)
		size := uint32(len(image))
		if r, _, _ := procQueryFullProcessImageNam.Call(handle, 0, uintptr(unsafe.Pointer(&image[0])), uintptr(unsafe.Pointer(&size))); r != 0 {
			exe = filepath.Base(syscall.UTF16ToString(image[:size]))
		}
	}
	return title, exe, true
}

type navJob struct {
	URL    string `json:"url"`
	Exe    string `json:"exe"`
	Marker string `json:"marker"`
	WaitMs int    `json:"waitMs"`
}

type navResult struct {
	Status string `json:"status"`
	Title  string `json:"title"`
	Exe    string `json:"exe,omitempty"`
}

// navCLI: browsers refuse their own pages (chrome://, edge://) on the command line, so Daykey opens a small local
// page whose title holds a one-time marker and, once that very tab is in front, types the address into the address
// bar: Ctrl+L, the address, Delete (drops any suggested ending), Enter. Nothing is typed unless the window in front
// belongs to the expected browser and shows the marker. The address is not a secret.
func navCLI() int {
	var job navJob
	if err := json.NewDecoder(os.Stdin).Decode(&job); err != nil || job.URL == "" || job.Exe == "" || job.Marker == "" {
		fmt.Fprintln(os.Stderr, "bad-job")
		return 2
	}
	if job.WaitMs <= 0 {
		job.WaitMs = 15000
	}
	report := func(result navResult) {
		text, _ := json.Marshal(result)
		fmt.Println(string(text))
	}
	inFront := func() (string, string, bool) {
		title, exe, ok := foregroundWindow()
		return title, exe, ok && strings.EqualFold(exe, job.Exe) && strings.Contains(title, job.Marker)
	}
	deadline := time.Now().Add(time.Duration(job.WaitMs) * time.Millisecond)
	for {
		title, exe, ready := inFront()
		if ready {
			break
		}
		if time.Now().After(deadline) {
			report(navResult{Status: "not-in-front", Title: title, Exe: exe})
			return 3
		}
		time.Sleep(150 * time.Millisecond)
	}
	// Let the page settle, then make sure it is still the one in front before the first key.
	time.Sleep(400 * time.Millisecond)
	if title, exe, ready := inFront(); !ready {
		report(navResult{Status: "not-in-front", Title: title, Exe: exe})
		return 3
	}
	chord := []input{
		{inputType: inputKeyboard, ki: keyboardInput{wVk: vkControl}},
		{inputType: inputKeyboard, ki: keyboardInput{wVk: vkL}},
		{inputType: inputKeyboard, ki: keyboardInput{wVk: vkL, dwFlags: keyeventfKeyUp}},
		{inputType: inputKeyboard, ki: keyboardInput{wVk: vkControl, dwFlags: keyeventfKeyUp}},
	}
	if err := send(chord); err != nil {
		report(navResult{Status: "blocked"})
		return 4
	}
	time.Sleep(250 * time.Millisecond)
	if err := unicodeText(job.URL); err != nil {
		report(navResult{Status: "blocked"})
		return 4
	}
	time.Sleep(120 * time.Millisecond)
	send(key(vkDelete))
	time.Sleep(60 * time.Millisecond)
	send(key(vkReturn))
	// The marker leaves the title once the browser has gone to the new page.
	for end := time.Now().Add(6 * time.Second); time.Now().Before(end); {
		time.Sleep(200 * time.Millisecond)
		title, exe, ok := foregroundWindow()
		if ok && !strings.Contains(title, job.Marker) {
			report(navResult{Status: "opened", Title: title, Exe: exe})
			return 0
		}
	}
	title, exe, _ := foregroundWindow()
	report(navResult{Status: "typed", Title: title, Exe: exe})
	return 0
}
