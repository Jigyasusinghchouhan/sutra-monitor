{{- define "sutra-k8s-collector.name" -}}sutra-k8s-collector{{- end -}}
{{- define "sutra-k8s-collector.secretName" -}}{{ default (printf "%s-token" (include "sutra-k8s-collector.name" .)) .Values.sutra.existingSecret }}{{- end -}}
{{- define "sutra-k8s-collector.labels" -}}
app.kubernetes.io/name: {{ include "sutra-k8s-collector.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end -}}
