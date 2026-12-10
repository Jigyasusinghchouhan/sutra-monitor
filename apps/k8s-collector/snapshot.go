package main

import (
	"sort"
	"time"
)

type inputs struct {
	nodes        []node
	namespaces   namespaceList
	pods         []pod
	deployments  []workload
	statefulsets []workload
	daemonsets   []workload
	events       []event
}

var pressureConditions = map[string]bool{"MemoryPressure": true, "DiskPressure": true, "PIDPressure": true, "NetworkUnavailable": true}

const maxEvents = 100

func buildSnapshot(in inputs, now time.Time) snapshot {
	s := snapshot{CollectorVersion: version, Nodes: []nodeOut{}, Namespaces: []namespaceOut{}, Workloads: []workloadOut{}, Pods: []podOut{}, Events: []eventOut{}}

	type usage struct {
		cpu, mem int64
		pods     int
	}
	perNode := map[string]*usage{}
	for _, p := range in.pods {
		pod := p
		out := podOut{Namespace: pod.Metadata.Namespace, Name: pod.Metadata.Name, Node: pod.Spec.NodeName, Phase: pod.Status.Phase, Ready: podReady(pod), Restarts: podRestarts(pod), Reason: podReason(pod)}
		out.OwnerKind, out.OwnerName = ownerOf(pod)
		if pod.Status.StartTime != nil {
			t := pod.Status.StartTime.UTC().Format(time.RFC3339)
			out.StartedAt = &t
		}
		s.Pods = append(s.Pods, out)
		if pod.Spec.NodeName != "" && pod.Status.Phase != "Succeeded" && pod.Status.Phase != "Failed" {
			u := perNode[pod.Spec.NodeName]
			if u == nil {
				u = &usage{}
				perNode[pod.Spec.NodeName] = u
			}
			u.pods++
			for _, c := range pod.Spec.Containers { // init containers run first and are not summed
				u.cpu += cpuMillis(c.Resources.Requests["cpu"])
				u.mem += memMiB(c.Resources.Requests["memory"])
			}
		}
	}

	for _, n := range in.nodes {
		o := nodeOut{Name: n.Metadata.Name, Conditions: []string{}, Unschedulable: n.Spec.Unschedulable, KubeletVersion: n.Status.NodeInfo.KubeletVersion,
			CPUAllocatableM: cpuMillis(n.Status.Allocatable["cpu"]), MemAllocatableMb: memMiB(n.Status.Allocatable["memory"]), PodsAllocatable: countOf(n.Status.Allocatable["pods"])}
		for _, c := range n.Status.Conditions {
			if c.Type == "Ready" {
				o.Ready = c.Status == "True"
			} else if pressureConditions[c.Type] && c.Status == "True" {
				o.Conditions = append(o.Conditions, c.Type)
			}
		}
		if u := perNode[n.Metadata.Name]; u != nil {
			o.CPURequestedM, o.MemRequestedMb, o.PodCount = u.cpu, u.mem, u.pods
		}
		s.Nodes = append(s.Nodes, o)
	}

	for _, ns := range in.namespaces.Items {
		s.Namespaces = append(s.Namespaces, namespaceOut{Name: ns.Metadata.Name, Phase: ns.Status.Phase})
	}

	replicated := func(kind string, items []workload) {
		for _, w := range items {
			desired := 1 // spec.replicas defaults to 1
			if w.Spec.Replicas != nil {
				desired = *w.Spec.Replicas
			}
			s.Workloads = append(s.Workloads, workloadOut{Kind: kind, Namespace: w.Metadata.Namespace, Name: w.Metadata.Name, Desired: desired, Ready: w.Status.ReadyReplicas, Updated: w.Status.UpdatedReplicas})
		}
	}
	replicated("Deployment", in.deployments)
	replicated("StatefulSet", in.statefulsets)
	for _, w := range in.daemonsets {
		s.Workloads = append(s.Workloads, workloadOut{Kind: "DaemonSet", Namespace: w.Metadata.Namespace, Name: w.Metadata.Name, Desired: w.Status.DesiredNumberScheduled, Ready: w.Status.NumberReady, Updated: w.Status.UpdatedNumberScheduled})
	}

	type stamped struct {
		out eventOut
		at  time.Time
	}
	var evs []stamped
	for _, e := range in.events {
		if e.Type != "Warning" {
			continue
		}
		var at time.Time
		switch {
		case e.LastTimestamp != nil:
			at = *e.LastTimestamp
		case e.EventTime != nil:
			at = *e.EventTime
		case e.FirstTimestamp != nil:
			at = *e.FirstTimestamp
		default:
			at = now
		}
		if now.Sub(at) > time.Hour {
			continue
		}
		ns := e.InvolvedObject.Namespace
		if ns == "" {
			ns = e.Metadata.Namespace
		}
		count := e.Count
		if count < 1 {
			count = 1
		}
		evs = append(evs, stamped{eventOut{Namespace: ns, InvolvedKind: e.InvolvedObject.Kind, InvolvedName: e.InvolvedObject.Name, Reason: e.Reason, Message: e.Message, Count: count, LastSeen: at.UTC().Format(time.RFC3339)}, at})
	}
	sort.Slice(evs, func(i, j int) bool { return evs[i].at.After(evs[j].at) })
	for i, e := range evs {
		if i >= maxEvents {
			break
		}
		s.Events = append(s.Events, e.out)
	}
	return s
}
