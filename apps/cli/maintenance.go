package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/url"
	"time"
)

var maintCols = []column{{"ID", "id"}, {"SCOPE", "scope"}, {"SERVER", "serverName"}, {"CHECK", "checkName"}, {"STARTS", "startsAt"}, {"ENDS", "endsAt"}, {"ENDED", "endedAt"}, {"REASON", "reason"}}

// maintenanceActive reports whether a window row is in effect at now.
func maintenanceActive(r map[string]any, now time.Time) bool {
	if r["endedAt"] != nil {
		return false
	}
	if e, ok := r["endsAt"].(string); ok {
		if t, err := time.Parse(time.RFC3339, e); err == nil && !t.After(now) {
			return false
		}
	}
	if s, ok := r["startsAt"].(string); ok {
		if t, err := time.Parse(time.RFC3339, s); err == nil && t.After(now) {
			return false
		}
	}
	return true
}

func (a *App) maintenance(args []string) error {
	if len(args) == 0 {
		return usageError("maintenance: expected list, start or end")
	}
	sub, rest := args[0], args[1:]
	fs := flag.NewFlagSet("maintenance "+sub, flag.ContinueOnError)
	o := outFlag(fs)
	switch sub {
	case "list":
		active := fs.Bool("active", false, "only windows that are currently in effect")
		if _, err := parse(fs, rest); err != nil {
			return err
		}
		if err := checkOut(*o); err != nil {
			return err
		}
		c, err := a.client()
		if err != nil {
			return err
		}
		raw, err := c.Do("GET", "/maintenance", nil, nil)
		if err != nil {
			return err
		}
		all, err := decodeList(raw, "windows")
		if err != nil {
			return err
		}
		rows := all[:0:0]
		now := time.Now()
		for _, r := range all {
			if *active && !maintenanceActive(r, now) {
				continue
			}
			rows = append(rows, r)
		}
		if *o == "json" {
			return printJSON(a.Out, rows)
		}
		printTable(a.Out, rows, maintCols)
	case "start":
		server := fs.String("server", "", "server id to silence")
		check := fs.String("check", "", "check id to silence")
		reason := fs.String("reason", "", "reason shown in the UI")
		dur := fs.Duration("for", 0, "duration from the start time, e.g. 2h (alternative to --ends)")
		startsF := fs.String("starts", "", "scheduled start (RFC3339); default now")
		endsF := fs.String("ends", "", "end time (RFC3339); omit for open-ended")
		if _, err := parse(fs, rest); err != nil {
			return err
		}
		if err := checkOut(*o); err != nil {
			return err
		}
		if (*server == "") == (*check == "") {
			return usageError("maintenance start: give exactly one of --server or --check")
		}
		if *dur != 0 && *endsF != "" {
			return usageError("maintenance start: use either --for or --ends")
		}
		if *dur < 0 {
			return usageError("--for must be positive")
		}
		body := map[string]any{}
		if *server != "" {
			body["scope"], body["targetId"] = "server", *server
		} else {
			body["scope"], body["targetId"] = "check", *check
		}
		if *reason != "" {
			body["reason"] = *reason
		}
		start := time.Now()
		if *startsF != "" {
			t, err := time.Parse(time.RFC3339, *startsF)
			if err != nil {
				return usageError("--starts must be RFC3339, e.g. 2026-01-02T15:04:05Z")
			}
			start = t
			body["startsAt"] = t.UTC().Format(time.RFC3339)
		}
		if *endsF != "" {
			t, err := time.Parse(time.RFC3339, *endsF)
			if err != nil {
				return usageError("--ends must be RFC3339, e.g. 2026-01-02T15:04:05Z")
			}
			body["endsAt"] = t.UTC().Format(time.RFC3339)
		} else if *dur > 0 {
			body["endsAt"] = start.Add(*dur).UTC().Format(time.RFC3339)
		}
		c, err := a.client()
		if err != nil {
			return err
		}
		raw, err := c.Do("POST", "/maintenance", nil, body)
		if err != nil {
			return err
		}
		var res map[string]any
		_ = json.Unmarshal(raw, &res)
		if *o == "json" {
			return printJSON(a.Out, res)
		}
		fmt.Fprintln(a.Out, "maintenance window started:", res["id"])
	case "end":
		pos, err := parse(fs, rest)
		if err != nil {
			return err
		}
		if len(pos) != 1 {
			return usageError("maintenance end <id>")
		}
		c, err := a.client()
		if err != nil {
			return err
		}
		if _, err := c.Do("PATCH", "/maintenance/"+url.PathEscape(pos[0]), nil, nil); err != nil {
			return err
		}
		if *o == "json" {
			return printJSON(a.Out, map[string]any{"ended": true, "id": pos[0]})
		}
		fmt.Fprintln(a.Out, "ended", pos[0])
	default:
		return usageError("maintenance: unknown subcommand " + sub)
	}
	return nil
}
