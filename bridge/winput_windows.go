//go:build windows

package main

import (
	"encoding/json"
	"fmt"
	"os"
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
)

const (
	inputKeyboard   = 1
	keyeventfKeyUp  = 0x0002
	keyeventfUnicod = 0x0004
	vkTab           = 0x09
	vkReturn        = 0x0D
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
