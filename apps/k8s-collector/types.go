package main

import "time"

// Minimal subsets of the Kubernetes API objects we read (plain JSON, no client-go).

type listMeta struct {
	Continue string `json:"continue"`
}
type objMeta struct {
	Name              string            `json:"name"`
	Namespace         string            `json:"namespace"`
	Labels            map[string]string `json:"labels"`
	OwnerReferences   []ownerRef        `json:"ownerReferences"`
	DeletionTimestamp *time.Time        `json:"deletionTimestamp"`
}
type ownerRef struct {
	Kind       string `json:"kind"`
	Name       string `json:"name"`
	Controller *bool  `json:"controller"`
}

type condition struct {
	Type   string `json:"type"`
	Status string `json:"status"`
	Reason string `json:"reason"`
}

type nodeList struct {
	Metadata listMeta `json:"metadata"`
	Items    []node   `json:"items"`
}
type node struct {
	Metadata objMeta `json:"metadata"`
	Spec     struct {
		Unschedulable bool `json:"unschedulable"`
	} `json:"spec"`
	Status struct {
		Conditions  []condition       `json:"conditions"`
		Allocatable map[string]string `json:"allocatable"`
		NodeInfo    struct {
			KubeletVersion string `json:"kubeletVersion"`
		} `json:"nodeInfo"`
	} `json:"status"`
}

type namespaceList struct {
	Metadata listMeta `json:"metadata"`
	Items    []struct {
		Metadata objMeta `json:"metadata"`
		Status   struct {
			Phase string `json:"phase"`
		} `json:"status"`
	} `json:"items"`
}

type podList struct {
	Metadata listMeta `json:"metadata"`
	Items    []pod    `json:"items"`
}
type containerSpec struct {
	Resources struct {
		Requests map[string]string `json:"requests"`
	} `json:"resources"`
}
type containerState struct {
	Waiting    *struct{ Reason string } `json:"waiting"`
	Terminated *struct {
		Reason   string `json:"reason"`
		ExitCode int    `json:"exitCode"`
	} `json:"terminated"`
	Running *struct{} `json:"running"`
}
type containerStatus struct {
	RestartCount int            `json:"restartCount"`
	State        containerState `json:"state"`
	LastState    containerState `json:"lastState"`
}
type pod struct {
	Metadata objMeta `json:"metadata"`
	Spec     struct {
		NodeName       string          `json:"nodeName"`
		Containers     []containerSpec `json:"containers"`
		InitContainers []containerSpec `json:"initContainers"`
	} `json:"spec"`
	Status struct {
		Phase                 string            `json:"phase"`
		Reason                string            `json:"reason"`
		StartTime             *time.Time        `json:"startTime"`
		Conditions            []condition       `json:"conditions"`
		ContainerStatuses     []containerStatus `json:"containerStatuses"`
		InitContainerStatuses []containerStatus `json:"initContainerStatuses"`
	} `json:"status"`
}

type workloadList struct {
	Metadata listMeta   `json:"metadata"`
	Items    []workload `json:"items"`
}
type workload struct {
	Metadata objMeta `json:"metadata"`
	Spec     struct {
		Replicas *int `json:"replicas"`
	} `json:"spec"`
	Status struct {
		Replicas               int `json:"replicas"`
		ReadyReplicas          int `json:"readyReplicas"`
		UpdatedReplicas        int `json:"updatedReplicas"`
		DesiredNumberScheduled int `json:"desiredNumberScheduled"`
		NumberReady            int `json:"numberReady"`
		UpdatedNumberScheduled int `json:"updatedNumberScheduled"`
	} `json:"status"`
}

type eventList struct {
	Metadata listMeta `json:"metadata"`
	Items    []event  `json:"items"`
}
type event struct {
	Metadata       objMeta    `json:"metadata"`
	Type           string     `json:"type"`
	Reason         string     `json:"reason"`
	Message        string     `json:"message"`
	Count          int        `json:"count"`
	LastTimestamp  *time.Time `json:"lastTimestamp"`
	EventTime      *time.Time `json:"eventTime"`
	FirstTimestamp *time.Time `json:"firstTimestamp"`
	InvolvedObject struct {
		Kind      string `json:"kind"`
		Name      string `json:"name"`
		Namespace string `json:"namespace"`
	} `json:"involvedObject"`
}

// ---- Snapshot sent to Sutra (/api/k8s/ingest) ----

type snapshot struct {
	CollectorVersion  string         `json:"collectorVersion"`
	KubernetesVersion string         `json:"kubernetesVersion,omitempty"`
	Nodes             []nodeOut      `json:"nodes"`
	Namespaces        []namespaceOut `json:"namespaces"`
	Workloads         []workloadOut  `json:"workloads"`
	Pods              []podOut       `json:"pods"`
	Events            []eventOut     `json:"events"`
}
type nodeOut struct {
	Name             string   `json:"name"`
	Ready            bool     `json:"ready"`
	Conditions       []string `json:"conditions"`
	Unschedulable    bool     `json:"unschedulable"`
	KubeletVersion   string   `json:"kubeletVersion"`
	CPUAllocatableM  int64    `json:"cpuAllocatableM"`
	CPURequestedM    int64    `json:"cpuRequestedM"`
	MemAllocatableMb int64    `json:"memAllocatableMb"`
	MemRequestedMb   int64    `json:"memRequestedMb"`
	PodsAllocatable  int64    `json:"podsAllocatable"`
	PodCount         int      `json:"podCount"`
}
type namespaceOut struct {
	Name  string `json:"name"`
	Phase string `json:"phase"`
}
type workloadOut struct {
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Desired   int    `json:"desired"`
	Ready     int    `json:"ready"`
	Updated   int    `json:"updated"`
}
type podOut struct {
	Namespace string  `json:"namespace"`
	Name      string  `json:"name"`
	Node      string  `json:"node,omitempty"`
	Phase     string  `json:"phase"`
	Ready     bool    `json:"ready"`
	Restarts  int     `json:"restarts"`
	Reason    string  `json:"reason,omitempty"`
	OwnerKind string  `json:"ownerKind,omitempty"`
	OwnerName string  `json:"ownerName,omitempty"`
	StartedAt *string `json:"startedAt,omitempty"`
}
type eventOut struct {
	Namespace    string `json:"namespace"`
	InvolvedKind string `json:"involvedKind"`
	InvolvedName string `json:"involvedName"`
	Reason       string `json:"reason"`
	Message      string `json:"message"`
	Count        int    `json:"count"`
	LastSeen     string `json:"lastSeen"`
}
