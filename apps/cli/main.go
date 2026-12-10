// Command sutra is a small CLI for the Sutra Monitor REST API (stdlib only).
package main

import (
	"fmt"
	"io"
	"os"
)

var version = "dev"

func main() {
	a := &App{Out: os.Stdout, Err: os.Stderr, Getenv: os.Getenv}
	os.Exit(a.Run(os.Args[1:]))
}

const usageText = `sutra - command line for Sutra Monitor

Usage: sutra <command> [flags]

Commands:
  servers list|get|create     manage monitored servers
  checks list|create|delete   manage checks (website/http, tcp, ping, snmp, ssl, dns, domain, heartbeat, agent checks...)
  incidents list|ack|resolve  work with incidents
  maintenance list|start|end  silence a server or check during planned work
  status                      one-screen health summary (exit 10 if degraded)
  enroll-token <server-id>    mint a 15-minute agent enrollment token
  completion bash|zsh|fish    print a shell completion script
  version

Environment:
  SUTRA_URL     base URL of the monitor, e.g. https://monitor.example.com
  SUTRA_TOKEN   personal API token (sutra_pat_...)

Global flags (any command): -o table|json   (default table; "json" is script friendly)

Exit codes: 0 ok, 1 error, 2 usage, 3 auth (401/403), 4 not found, 5 API rejected, 6 network, 10 status degraded.
`

// App holds I/O so commands are testable.
type App struct {
	Out    io.Writer
	Err    io.Writer
	Getenv func(string) string
}

func (a *App) Run(args []string) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Fprint(a.Out, usageText)
		if len(args) == 0 {
			return ExitUsage
		}
		return ExitOK
	}
	cmd, rest := args[0], args[1:]
	switch cmd {
	case "version", "--version":
		fmt.Fprintln(a.Out, "sutra", version)
		return ExitOK
	case "completion":
		return a.completion(rest)
	}
	var err error
	switch cmd {
	case "servers":
		err = a.servers(rest)
	case "checks":
		err = a.checks(rest)
	case "incidents":
		err = a.incidents(rest)
	case "maintenance":
		err = a.maintenance(rest)
	case "status":
		err = a.status(rest)
	case "enroll-token":
		err = a.enrollToken(rest)
	default:
		fmt.Fprintf(a.Err, "sutra: unknown command %q\n\n%s", cmd, usageText)
		return ExitUsage
	}
	if err != nil {
		if ue, ok := err.(usageError); ok {
			fmt.Fprintln(a.Err, "sutra:", ue.Error())
			return ExitUsage
		}
		if err == errDegraded {
			return ExitDegraded
		}
		fmt.Fprintln(a.Err, "sutra:", err)
		return exitCodeFor(err)
	}
	return ExitOK
}

type usageError string

func (u usageError) Error() string { return string(u) }
