package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Exit codes (documented in docs/CLI.md).
const (
	ExitOK       = 0
	ExitError    = 1 // unexpected / generic failure
	ExitUsage    = 2
	ExitAuth     = 3 // 401 / 403
	ExitNotFound = 4
	ExitAPI      = 5 // other API rejection (400, 409, 5xx)
	ExitNetwork  = 6
	ExitDegraded = 10 // `status`: reachable but something is unhealthy
)

// APIError carries the HTTP status and the exit code to use.
type APIError struct {
	Status  int
	Message string
	Code    int
}

func (e *APIError) Error() string { return e.Message }

// Client talks to the Sutra Monitor REST API with a personal API token.
type Client struct {
	BaseURL string
	Token   string
	HTTP    *http.Client
}

func NewClient(base, token string) *Client {
	return &Client{BaseURL: strings.TrimRight(base, "/"), Token: token, HTTP: &http.Client{Timeout: 30 * time.Second}}
}

// Do sends a request and returns the unwrapped payload. Two response shapes exist in the API:
// the envelope {success,data,message} (servers, incidents list, status ...) and plain objects
// ({checks:[...]}, {error:"..."}) on older routes. Envelope responses are unwrapped to `data`.
func (c *Client) Do(method, path string, query url.Values, body any) (json.RawMessage, error) {
	u := c.BaseURL + "/api" + path
	if len(query) > 0 {
		u += "?" + query.Encode()
	}
	var rdr io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, u, rdr)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "sutra-cli")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, &APIError{Message: "cannot reach " + c.BaseURL + ": " + err.Error(), Code: ExitNetwork}
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 32<<20))

	var probe map[string]json.RawMessage
	isJSON := json.Unmarshal(raw, &probe) == nil

	msg := ""
	var payload json.RawMessage = raw
	if isJSON {
		if _, env := probe["success"]; env {
			if m, ok := probe["message"]; ok {
				_ = json.Unmarshal(m, &msg)
			}
			if d, ok := probe["data"]; ok {
				payload = d
			}
		} else if e, ok := probe["error"]; ok {
			_ = json.Unmarshal(e, &msg)
		}
	}
	if resp.StatusCode >= 400 {
		return nil, classify(resp.StatusCode, msg, isJSON)
	}
	if !isJSON && len(bytes.TrimSpace(raw)) > 0 {
		return nil, &APIError{Status: resp.StatusCode, Code: ExitAPI, Message: fmt.Sprintf("unexpected non-JSON response from %s (is SUTRA_URL correct?)", c.BaseURL)}
	}
	return payload, nil
}

func classify(status int, msg string, isJSON bool) *APIError {
	switch {
	case status == 401:
		return &APIError{Status: status, Code: ExitAuth, Message: "authentication failed (401): the server rejected the token, or none was recognised. " +
			"Set SUTRA_TOKEN to a valid personal API token (sutra_pat_...) that has not expired or been revoked; the API does not accept cookie-less requests without one."}
	case status == 403:
		return &APIError{Status: status, Code: ExitAuth, Message: "forbidden (403): " + orDefault(msg, "your account's role cannot perform this action")}
	case status == 404:
		return &APIError{Status: status, Code: ExitNotFound, Message: "not found: " + orDefault(msg, "resource does not exist")}
	}
	if msg == "" {
		msg = http.StatusText(status)
		if !isJSON {
			msg += " (non-JSON body; check SUTRA_URL)"
		}
	}
	return &APIError{Status: status, Code: ExitAPI, Message: fmt.Sprintf("API error (%d): %s", status, msg)}
}

func orDefault(s, d string) string {
	if s == "" {
		return d
	}
	return s
}

func exitCodeFor(err error) int {
	var ae *APIError
	if errors.As(err, &ae) {
		return ae.Code
	}
	return ExitError
}
