//go:build !windows

package main

import (
	"fmt"
	"os"
)

func typeCLI() int {
	fmt.Fprintln(os.Stderr, "unsupported")
	return 5
}

func clipCLI() int {
	fmt.Fprintln(os.Stderr, "unsupported")
	return 5
}

func navCLI() int {
	fmt.Fprintln(os.Stderr, "unsupported")
	return 5
}
