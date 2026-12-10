package main

import (
	"encoding/json"
	"testing"
	"time"
)

func TestParseQuantity(t *testing.T) {
	for in, want := range map[string]int64{"100m": 100, "2": 2000, "1500000n": 2, "0.5": 500, "1e3": 1000000, "": 0, "abc": 0} {
		if got := cpuMillis(in); got != want {
			t.Errorf("cpuMillis(%q)=%d want %d", in, got, want)
		}
	}
	for in, want := range map[string]int64{"128Mi": 128, "1Gi": 1024, "1G": 953, "512Ki": 0, "1048576": 1, "": 0} {
		if got := memMiB(in); got != want {
			t.Errorf("memMiB(%q)=%d want %d", in, got, want)
		}
	}
	if countOf("110") != 110 {
		t.Error("countOf")
	}
}

func decodePod(t *testing.T, s string) pod {
	t.Helper()
	var p pod
	if err := json.Unmarshal([]byte(s), &p); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestPodReason(t *testing.T) {
	cases := []struct{ name, json, want string }{
		{"crashloop", `{"status":{"phase":"Running","containerStatuses":[{"restartCount":9,"state":{"waiting":{"reason":"CrashLoopBackOff"}}}]}}`, "CrashLoopBackOff"},
		{"oom behind crashloop", `{"status":{"phase":"Running","containerStatuses":[{"restartCount":3,"state":{"waiting":{"reason":"CrashLoopBackOff"}},"lastState":{"terminated":{"reason":"OOMKilled","exitCode":137}}}]}}`, "OOMKilled"},
		{"image pull", `{"status":{"phase":"Pending","containerStatuses":[{"state":{"waiting":{"reason":"ImagePullBackOff"}}}]}}`, "ImagePullBackOff"},
		{"unschedulable", `{"status":{"phase":"Pending","conditions":[{"type":"PodScheduled","status":"False","reason":"Unschedulable"}]}}`, "Unschedulable"},
		{"evicted", `{"status":{"phase":"Failed","reason":"Evicted"}}`, "Evicted"},
		{"creating is benign but reported low priority", `{"status":{"phase":"Pending","containerStatuses":[{"state":{"waiting":{"reason":"ContainerCreating"}}}]}}`, "ContainerCreating"},
		{"healthy", `{"status":{"phase":"Running","conditions":[{"type":"Ready","status":"True"}],"containerStatuses":[{"state":{"running":{}}}]}}`, ""},
		{"completed", `{"status":{"phase":"Succeeded","containerStatuses":[{"state":{"terminated":{"reason":"Completed","exitCode":0}}}]}}`, ""},
		{"init failing", `{"status":{"phase":"Pending","initContainerStatuses":[{"state":{"waiting":{"reason":"CrashLoopBackOff"}}}]}}`, "CrashLoopBackOff"},
	}
	for _, c := range cases {
		if got := podReason(decodePod(t, c.json)); got != c.want {
			t.Errorf("%s: got %q want %q", c.name, got, c.want)
		}
	}
}

func TestOwnerOf(t *testing.T) {
	k, n := ownerOf(decodePod(t, `{"metadata":{"labels":{"pod-template-hash":"7d9f8b6c4"},"ownerReferences":[{"kind":"ReplicaSet","name":"web-api-7d9f8b6c4","controller":true}]}}`))
	if k != "Deployment" || n != "web-api" {
		t.Errorf("replicaset: %s/%s", k, n)
	}
	k, n = ownerOf(decodePod(t, `{"metadata":{"ownerReferences":[{"kind":"StatefulSet","name":"db","controller":true}]}}`))
	if k != "StatefulSet" || n != "db" {
		t.Errorf("statefulset: %s/%s", k, n)
	}
	if k, _ = ownerOf(decodePod(t, `{"metadata":{"ownerReferences":[{"kind":"Job","name":"j","controller":true}]}}`)); k != "" {
		t.Errorf("job must have no workload owner, got %q", k)
	}
}

func TestBuildSnapshot(t *testing.T) {
	var nodes nodeList
	_ = json.Unmarshal([]byte(`{"items":[{"metadata":{"name":"n1"},"status":{"conditions":[{"type":"Ready","status":"True"},{"type":"MemoryPressure","status":"True"}],"allocatable":{"cpu":"4","memory":"8Gi","pods":"110"},"nodeInfo":{"kubeletVersion":"v1.30.1"}}}]}`), &nodes)
	var pods podList
	_ = json.Unmarshal([]byte(`{"items":[
	 {"metadata":{"name":"a","namespace":"prod"},"spec":{"nodeName":"n1","containers":[{"resources":{"requests":{"cpu":"250m","memory":"256Mi"}}},{"resources":{"requests":{"cpu":"250m"}}}]},"status":{"phase":"Running"}},
	 {"metadata":{"name":"done","namespace":"prod"},"spec":{"nodeName":"n1","containers":[{"resources":{"requests":{"cpu":"1"}}}]},"status":{"phase":"Succeeded"}}]}`), &pods)
	var deps workloadList
	_ = json.Unmarshal([]byte(`{"items":[{"metadata":{"name":"web","namespace":"prod"},"spec":{"replicas":3},"status":{"readyReplicas":1,"updatedReplicas":3}},{"metadata":{"name":"def","namespace":"prod"},"spec":{},"status":{"readyReplicas":1}}]}`), &deps)
	var ds workloadList
	_ = json.Unmarshal([]byte(`{"items":[{"metadata":{"name":"agent","namespace":"kube-system"},"status":{"desiredNumberScheduled":4,"numberReady":3,"updatedNumberScheduled":4}}]}`), &ds)
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	old, recent := now.Add(-3*time.Hour), now.Add(-5*time.Minute)
	evs := []event{
		{Type: "Warning", Reason: "BackOff", Message: "old", LastTimestamp: &old},
		{Type: "Warning", Reason: "FailedScheduling", Message: "recent", LastTimestamp: &recent, Count: 0},
		{Type: "Normal", Reason: "Pulled", Message: "n", LastTimestamp: &recent},
	}
	s := buildSnapshot(inputs{nodes: nodes.Items, pods: pods.Items, deployments: deps.Items, daemonsets: ds.Items, events: evs}, now)

	n := s.Nodes[0]
	if !n.Ready || len(n.Conditions) != 1 || n.Conditions[0] != "MemoryPressure" || n.CPUAllocatableM != 4000 || n.MemAllocatableMb != 8192 || n.PodsAllocatable != 110 {
		t.Errorf("node: %+v", n)
	}
	if n.CPURequestedM != 500 || n.MemRequestedMb != 256 || n.PodCount != 1 {
		t.Errorf("node requests must exclude finished pods: %+v", n)
	}
	if len(s.Workloads) != 3 || s.Workloads[0].Desired != 3 || s.Workloads[0].Ready != 1 || s.Workloads[1].Desired != 1 || s.Workloads[2].Desired != 4 || s.Workloads[2].Ready != 3 {
		t.Errorf("workloads: %+v", s.Workloads)
	}
	if len(s.Events) != 1 || s.Events[0].Reason != "FailedScheduling" || s.Events[0].Count != 1 {
		t.Errorf("events: %+v", s.Events)
	}
}
