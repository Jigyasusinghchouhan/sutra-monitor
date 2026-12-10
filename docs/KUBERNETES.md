# Kubernetes monitoring

A small Go collector (`apps/k8s-collector`, static binary, plain `net/http`, no client-go) runs as a one-replica Deployment inside the cluster,
reads the cluster through the in-cluster API with a **read-only** service account, and pushes a snapshot to Sutra Monitor every 30 s.

## What is reported

Nodes (ready, pressure conditions, CPU/memory allocatable vs requested, pod count), namespaces, Deployments / StatefulSets / DaemonSets
(desired vs ready), pods (phase, restarts, reasons such as `CrashLoopBackOff`, `OOMKilled`, `ImagePullBackOff`, `Unschedulable`, `Evicted`) and the last
hour of Warning events. Pods owned by Jobs or running bare are listed under their namespace but belong to no workload. Init-container requests are not summed into node "requested".

## Install

1. In Sutra open **Kubernetes -> Add a cluster** (admin). Copy the token: it is shown once and only its hash is stored.
2. Install the chart (build and push the image first: `apps/k8s-collector/Dockerfile`):

```
helm install sutra-k8s-collector deploy/helm/sutra-k8s-collector \
  --namespace sutra-monitoring --create-namespace \
  --set sutra.url=https://monitor.example.com --set sutra.token=<token> \
  --set image.repository=<registry>/sutra-k8s-collector
```

Use `sutra.existingSecret` (a Secret with key `token`) to keep the token out of Helm values, and `sutra.caConfigMap` for a private CA in front of Sutra.
The ClusterRole grants only `list` on nodes, namespaces, pods, events, deployments, statefulsets, daemonsets. No secrets or configmaps.
Rotate or revoke the token from the cluster row (`POST`/`DELETE /api/k8s/clusters/{id}`); revoking cuts the collector off immediately and deletes the cluster's inventory.

## Alerting

The worker turns unhealthy objects into the normal incident pipeline (notifications, escalation, maintenance windows). A check of type `k8s_workload` or `k8s_node`
is created for a workload or node once it has been unhealthy for `MONITOR_K8S_GRACE_SEC` (default 120 s; rollouts are transient). It fails while desired > ready (critical when
nothing is ready, a pod is crash-looping/OOMKilled/failing to pull, or a node is NotReady; warning otherwise), recovers when healthy, and is archived when the object or cluster disappears.
While a collector is silent for more than 5 minutes nothing is judged (the cluster shows "Collector silent"). There is no alert for the collector itself being offline yet.

## API

`POST /api/k8s/ingest` (collector, bearer token) · `GET|POST /api/k8s/clusters` · `GET|DELETE|POST /api/k8s/clusters/{id}` (`?namespace=&workload=Kind/name` drills down).

## Develop

`cd apps/k8s-collector && go vet ./... && go test ./...`; pure TypeScript logic: `apps/worker/src/k8s-health.ts`, `src/lib/k8s-ingest.ts`, `src/lib/k8s-view.ts`.
