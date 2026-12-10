package main

import "strings"

// benignWaiting reasons are normal start-up states, not failures.
var benignWaiting = map[string]bool{"ContainerCreating": true, "PodInitializing": true}

func statusReason(cs containerStatus) string {
	if w := cs.State.Waiting; w != nil && w.Reason != "" && !benignWaiting[w.Reason] {
		// A crash loop caused by the kernel OOM killer is reported as OOMKilled: that is the actionable cause.
		if w.Reason == "CrashLoopBackOff" && cs.LastState.Terminated != nil && cs.LastState.Terminated.Reason == "OOMKilled" {
			return "OOMKilled"
		}
		return w.Reason
	}
	if t := cs.State.Terminated; t != nil && t.ExitCode != 0 && t.Reason != "" {
		return t.Reason
	}
	// Restarted after an OOM kill and currently running: still worth surfacing.
	if cs.State.Running != nil && cs.RestartCount > 0 && cs.LastState.Terminated != nil && cs.LastState.Terminated.Reason == "OOMKilled" {
		return "OOMKilled"
	}
	return ""
}

// podReason returns the most actionable reason a pod is unhealthy ("" when nothing is wrong).
func podReason(p pod) string {
	if p.Status.Reason == "Evicted" {
		return "Evicted"
	}
	for _, cs := range append(append([]containerStatus{}, p.Status.InitContainerStatuses...), p.Status.ContainerStatuses...) {
		if r := statusReason(cs); r != "" {
			return r
		}
	}
	if p.Status.Phase == "Pending" {
		for _, c := range p.Status.Conditions {
			if c.Type == "PodScheduled" && c.Status == "False" && c.Reason != "" {
				return c.Reason // Unschedulable
			}
		}
	}
	for _, cs := range p.Status.ContainerStatuses {
		if w := cs.State.Waiting; w != nil && benignWaiting[w.Reason] {
			return w.Reason
		}
	}
	return ""
}

func podReady(p pod) bool {
	for _, c := range p.Status.Conditions {
		if c.Type == "Ready" {
			return c.Status == "True"
		}
	}
	return false
}

func podRestarts(p pod) int {
	n := 0
	for _, cs := range p.Status.ContainerStatuses {
		n += cs.RestartCount
	}
	return n
}

// ownerOf maps a pod to its top-level workload (Deployment / StatefulSet / DaemonSet); Jobs, bare pods etc. have none.
func ownerOf(p pod) (kind, name string) {
	for _, o := range p.Metadata.OwnerReferences {
		if o.Controller != nil && !*o.Controller {
			continue
		}
		switch o.Kind {
		case "StatefulSet", "DaemonSet":
			return o.Kind, o.Name
		case "ReplicaSet":
			// ReplicaSet "<deployment>-<pod-template-hash>": strip the hash to get the Deployment.
			if hash := p.Metadata.Labels["pod-template-hash"]; hash != "" && strings.HasSuffix(o.Name, "-"+hash) {
				return "Deployment", strings.TrimSuffix(o.Name, "-"+hash)
			}
			if i := strings.LastIndex(o.Name, "-"); i > 0 {
				return "Deployment", o.Name[:i]
			}
		}
	}
	return "", ""
}
