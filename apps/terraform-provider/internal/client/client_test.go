package client

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func mock(t *testing.T) (*Client, *[]string) {
	var calls []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.Path)
		if r.Header.Get("Authorization") != "Bearer sutra_pat_x" {
			w.WriteHeader(401)
			w.Write([]byte(`{"error":"Unauthorized"}`))
			return
		}
		switch r.Method + " " + r.URL.Path {
		case "GET /api/servers":
			w.Write([]byte(`{"success":true,"data":{"servers":[{"id":"s1","name":"web","environment":"aws","tags":["production"],"awsRegion":"us-east-1"}]},"message":null}`))
		case "POST /api/servers":
			var b map[string]any
			json.NewDecoder(r.Body).Decode(&b)
			if b["displayName"] != "web" {
				t.Errorf("body %v", b)
			}
			w.WriteHeader(201)
			w.Write([]byte(`{"success":true,"data":{"server":{"id":"s1","name":"web"}},"message":null}`))
		case "GET /api/checks":
			w.Write([]byte(`{"checks":[{"id":"c1","checkType":"tcp","name":"db","serverId":null,"config":{"hostname":"h","port":5432},"intervalSec":60,"enabled":true}]}`))
		case "POST /api/checks":
			w.WriteHeader(201)
			w.Write([]byte(`{"check":{"id":"c2","checkType":"heartbeat","name":"j"},"heartbeatToken":"tok"}`))
		case "DELETE /api/checks/c1":
			w.Write([]byte(`{"deleted":true}`))
		case "POST /api/notification-channels":
			w.WriteHeader(201)
			w.Write([]byte(`{"id":"n1"}`))
		case "DELETE /api/servers/gone":
			w.WriteHeader(404)
			w.Write([]byte(`{"success":false,"data":null,"message":"Server not found."}`))
		default:
			w.WriteHeader(500)
		}
	}))
	t.Cleanup(srv.Close)
	return New(srv.URL+"/", "sutra_pat_x"), &calls
}

func TestServers(t *testing.T) {
	c, _ := mock(t)
	l, err := c.ListServers()
	if err != nil || len(l) != 1 || l[0].Hosting != "aws" || *l[0].AWSRegion != "us-east-1" {
		t.Fatalf("%v %+v", err, l)
	}
	s, err := c.CreateServer(map[string]any{"displayName": "web"})
	if err != nil || s.ID != "s1" {
		t.Fatal(err)
	}
	if err := c.DeleteServer("gone"); !IsNotFound(err) || !strings.Contains(err.Error(), "Server not found") {
		t.Fatalf("%v", err)
	}
}

func TestChecksAndChannels(t *testing.T) {
	c, _ := mock(t)
	ch, err := c.GetCheck("c1")
	if err != nil || ch.ServerID != nil || ch.Config["hostname"] != "h" {
		t.Fatalf("%v %+v", err, ch)
	}
	if _, err := c.GetCheck("nope"); !IsNotFound(err) {
		t.Fatal("want not found")
	}
	_, tok, err := c.CreateCheck(map[string]any{"checkType": "heartbeat"})
	if err != nil || tok != "tok" {
		t.Fatal(err, tok)
	}
	if err := c.DeleteCheck("c1"); err != nil {
		t.Fatal(err)
	}
	id, err := c.CreateChannel(map[string]any{"kind": "slack"})
	if err != nil || id != "n1" {
		t.Fatal(err)
	}
}

func TestUnauthorized(t *testing.T) {
	c, _ := mock(t)
	c.Token = "bad"
	_, err := c.ListServers()
	if ae, ok := err.(*APIError); !ok || ae.Status != 401 || !strings.Contains(ae.Message, "sutra_pat_") {
		t.Fatalf("%v", err)
	}
}
