//go:build !windows

package main

import (
	"io"
	"net"
	"os/exec"
	"syscall"
	"time"
)

func dial(address string, timeout time.Duration) (io.ReadWriteCloser, error) {
	return net.DialTimeout("unix", address, timeout)
}

func launch(cmd *exec.Cmd) error {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

func shellCommand(command string) *exec.Cmd {
	return exec.Command("/bin/sh", "-c", command)
}

func prepareTree(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

func killTree(cmd *exec.Cmd) {
	if cmd.Process != nil {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
}

func dialNative(address string, timeout time.Duration) (io.ReadWriteCloser, error) {
	return dial(address, timeout)
}
