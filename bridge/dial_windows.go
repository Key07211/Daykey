//go:build windows

package main

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"strconv"
	"syscall"
	"time"

	"github.com/Microsoft/go-winio"
)

// Browser traffic is duplex. A synchronous ReadFile must not block a
// concurrent write on the same pipe while waiting for the next command.
func dialNative(address string, timeout time.Duration) (io.ReadWriteCloser, error) {
	return winio.DialPipe(address, &timeout)
}

const errorPipeBusy = syscall.Errno(231)

// A named pipe opens like a file. When every instance is busy, wait a moment and try again.
func dial(address string, timeout time.Duration) (io.ReadWriteCloser, error) {
	deadline := time.Now().Add(timeout)
	for {
		file, err := os.OpenFile(address, os.O_RDWR, 0)
		if err == nil {
			return file, nil
		}
		var errno syscall.Errno
		if !errors.As(err, &errno) || errno != errorPipeBusy || time.Now().After(deadline) {
			return nil, err
		}
		time.Sleep(50 * time.Millisecond)
	}
}

const (
	detachedProcess       = 0x00000008
	createNewProcessGroup = 0x00000200
	createNoWindow        = 0x08000000
)

func launch(cmd *exec.Cmd) error {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: detachedProcess | createNewProcessGroup}
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

// PowerShell, because that is what agents on Windows write commands for.
func shellCommand(command string) *exec.Cmd {
	return exec.Command("powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command)
}

func prepareTree(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow}
}

func killTree(cmd *exec.Cmd) {
	if cmd.Process == nil {
		return
	}
	kill := exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(cmd.Process.Pid))
	kill.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow}
	if kill.Run() != nil {
		_ = cmd.Process.Kill()
	}
}
