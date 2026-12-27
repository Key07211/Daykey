package main

import (
	"bufio"
	"context"
	"errors"
	"net"
	"testing"
	"time"
)

func TestIndependentDeadlines(t *testing.T) {
	c := newClient("codex")
	results := make(chan error, 2)
	for _, slow := range []bool{true, false} {
		client, server := net.Pipe()
		go func(slow bool) {
			defer server.Close()
			bufio.NewReader(server).ReadBytes('\n')
			if !slow {
				server.Write([]byte("{\"ok\":true,\"result\":{}}\n"))
			}
			server.Read(make([]byte, 1))
		}(slow)
		go func(slow bool) {
			budget := time.Second
			if slow {
				budget = 50 * time.Millisecond
			}
			ctx, cancel := context.WithTimeout(context.Background(), budget)
			defer cancel()
			_, err := c.exchange(ctx, client, "synthetic", "list", nil)
			results <- err
		}(slow)
	}
	var timeout, ok int
	for i := 0; i < 2; i++ {
		var ae *AppError
		err := <-results
		if err == nil {
			ok++
		} else if errors.As(err, &ae) && ae.Code == "timeout" {
			timeout++
		} else {
			t.Fatal(err)
		}
	}
	if timeout != 1 || ok != 1 {
		t.Fatal(timeout, ok)
	}
}
