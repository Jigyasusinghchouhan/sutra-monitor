// Package client is a minimal Sutra Monitor REST client (personal API token, Bearer auth).
package client

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

type Client struct {
	BaseURL string
	Token   string
	HTTP    *http.Client
}

type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("sutra API error (%d): %s", e.Status, e.Message)
}

func IsNotFound(err error) bool {
	ae, ok := err.(*APIError)
	return ok && ae.Status == 404
}

func New(base, token string) *Client {
	return &Client{BaseURL: strings.TrimRight(base, "/"), Token: token, HTTP: &http.Client{Timeout: 30 * time.Second}}
}

// Do returns the unwrapped payload: envelope responses ({success,data,message}) yield `data`,
// older routes ({checks:[...]}, {error}) are returned as-is.
func (c *Client) Do(method, path string, body any) (json.RawMessage, error) {
	var rdr io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, c.BaseURL+"/api"+path, rdr)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "terraform-provider-sutra")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	var probe map[string]json.RawMessage
	isJSON := json.Unmarshal(raw, &probe) == nil
	var msg string
	payload := json.RawMessage(raw)
	if isJSON {
		if _, env := probe["success"]; env {
			_ = json.Unmarshal(probe["message"], &msg)
			if d, ok := probe["data"]; ok {
				payload = d
			}
		} else if e, ok := probe["error"]; ok {
			_ = json.Unmarshal(e, &msg)
		}
	}
	if resp.StatusCode >= 400 {
		if resp.StatusCode == 401 {
			msg = "token missing, invalid, expired or revoked (use a personal API token sutra_pat_...)"
		}
		if msg == "" {
			msg = http.StatusText(resp.StatusCode)
		}
		return nil, &APIError{Status: resp.StatusCode, Message: msg}
	}
	if !isJSON && len(bytes.TrimSpace(raw)) > 0 {
		return nil, &APIError{Status: resp.StatusCode, Message: "non-JSON response; check the provider url"}
	}
	return payload, nil
}

type Server struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	HostLabel      string   `json:"hostLabel"`
	Hosting        string   `json:"environment"` // "aws" | "on_prem" (the API calls hosting "environment")
	Tags           []string `json:"tags"`
	AgentStatus    string   `json:"agentStatus"`
	HealthStatus   string   `json:"healthStatus"`
	AWSInstanceID  *string  `json:"awsInstanceId"`
	AWSRegion      *string  `json:"awsRegion"`
	OSFamily       *string  `json:"osFamily"`
	CheckIntervalS int64    `json:"checkIntervalSec"`
}

func (c *Client) ListServers() ([]Server, error) {
	raw, err := c.Do("GET", "/servers", nil)
	if err != nil {
		return nil, err
	}
	var d struct {
		Servers []Server `json:"servers"`
	}
	return d.Servers, json.Unmarshal(raw, &d)
}

func (c *Client) GetServer(id string) (*Server, error) {
	raw, err := c.Do("GET", "/servers/"+id, nil)
	if err != nil {
		return nil, err
	}
	var d struct {
		Server Server `json:"server"`
	}
	if err := json.Unmarshal(raw, &d); err != nil {
		return nil, err
	}
	return &d.Server, nil
}

func (c *Client) CreateServer(body map[string]any) (*Server, error) {
	raw, err := c.Do("POST", "/servers", body)
	if err != nil {
		return nil, err
	}
	var d struct {
		Server Server `json:"server"`
	}
	if err := json.Unmarshal(raw, &d); err != nil {
		return nil, err
	}
	return &d.Server, nil
}

func (c *Client) UpdateServer(id string, body map[string]any) error {
	_, err := c.Do("PATCH", "/servers/"+id, body)
	return err
}

func (c *Client) DeleteServer(id string) error {
	_, err := c.Do("DELETE", "/servers/"+id, nil)
	return err
}

type Check struct {
	ID                string         `json:"id"`
	CheckType         string         `json:"checkType"`
	Name              string         `json:"name"`
	ServerID          *string        `json:"serverId"`
	Config            map[string]any `json:"config"`
	IntervalSec       int64          `json:"intervalSec"`
	FailureThreshold  int64          `json:"failureThreshold"`
	RecoveryThreshold int64          `json:"recoveryThreshold"`
	Enabled           bool           `json:"enabled"`
	IsPublic          bool           `json:"isPublic"`
}

// ListChecks has no per-id GET in the API, so single-check reads filter the list.
func (c *Client) ListChecks() ([]Check, error) {
	raw, err := c.Do("GET", "/checks", nil)
	if err != nil {
		return nil, err
	}
	var d struct {
		Checks []Check `json:"checks"`
	}
	return d.Checks, json.Unmarshal(raw, &d)
}

func (c *Client) GetCheck(id string) (*Check, error) {
	all, err := c.ListChecks()
	if err != nil {
		return nil, err
	}
	for i := range all {
		if all[i].ID == id {
			return &all[i], nil
		}
	}
	return nil, &APIError{Status: 404, Message: "check not found"}
}

// CreateCheck returns the check and the one-time heartbeat token (heartbeat checks only).
func (c *Client) CreateCheck(body map[string]any) (*Check, string, error) {
	raw, err := c.Do("POST", "/checks", body)
	if err != nil {
		return nil, "", err
	}
	var d struct {
		Check          Check  `json:"check"`
		HeartbeatToken string `json:"heartbeatToken"`
	}
	if err := json.Unmarshal(raw, &d); err != nil {
		return nil, "", err
	}
	return &d.Check, d.HeartbeatToken, nil
}

func (c *Client) UpdateCheck(id string, body map[string]any) error {
	_, err := c.Do("PATCH", "/checks/"+id, body)
	return err
}

func (c *Client) DeleteCheck(id string) error {
	_, err := c.Do("DELETE", "/checks/"+id, nil)
	return err
}

type Channel struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	Name       string `json:"name"`
	Enabled    bool   `json:"enabled"`
	PolicyOnly bool   `json:"policyOnly"`
	Signed     bool   `json:"signed"`
}

func (c *Client) ListChannels() ([]Channel, error) {
	raw, err := c.Do("GET", "/notification-channels", nil)
	if err != nil {
		return nil, err
	}
	var d struct {
		Channels []Channel `json:"channels"`
	}
	return d.Channels, json.Unmarshal(raw, &d)
}

func (c *Client) GetChannel(id string) (*Channel, error) {
	all, err := c.ListChannels()
	if err != nil {
		return nil, err
	}
	for i := range all {
		if all[i].ID == id {
			return &all[i], nil
		}
	}
	return nil, &APIError{Status: 404, Message: "channel not found"}
}

func (c *Client) CreateChannel(body map[string]any) (string, error) {
	raw, err := c.Do("POST", "/notification-channels", body)
	if err != nil {
		return "", err
	}
	var d struct {
		ID string `json:"id"`
	}
	return d.ID, json.Unmarshal(raw, &d)
}

func (c *Client) UpdateChannel(id string, body map[string]any) error {
	_, err := c.Do("PATCH", "/notification-channels/"+id, body)
	return err
}

func (c *Client) DeleteChannel(id string) error {
	_, err := c.Do("DELETE", "/notification-channels/"+id, nil)
	return err
}
