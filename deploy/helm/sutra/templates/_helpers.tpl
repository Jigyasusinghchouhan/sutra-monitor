{{- define "sutra.name" -}}{{ .Release.Name }}-sutra{{- end -}}
{{- define "sutra.image" -}}{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}{{- end -}}
{{- define "sutra.migratorImage" -}}{{ .Values.image.migratorRepository }}:{{ .Values.image.tag | default .Chart.AppVersion }}{{- end -}}
{{- define "sutra.labels" -}}
app.kubernetes.io/name: sutra
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}
{{- define "sutra.selector" -}}
app.kubernetes.io/name: sutra
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}
{{- define "sutra.secretName" -}}{{ .Values.existingSecret | default (printf "%s-secrets" (include "sutra.name" .)) }}{{- end -}}
{{- define "sutra.dbSecretName" -}}{{ printf "%s-db" (include "sutra.name" .) }}{{- end -}}
{{/* Env shared by web, worker and the migration job. DATABASE_URL always comes from a Secret. */}}
{{- define "sutra.env" -}}
- name: NODE_ENV
  value: production
- name: NEXT_PUBLIC_APP_URL
  value: {{ .Values.config.appUrl | quote }}
- name: MONITOR_ENV_NAME
  value: {{ .Values.config.envName | quote }}
- name: DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ include "sutra.secretName" . }}
      key: DATABASE_URL
- name: DATABASE_SSL
  value: {{ ternary "disable" "" .Values.database.bundled.enabled | quote }}
{{- range $k, $v := .Values.config.extraEnv }}
- name: {{ $k }}
  value: {{ $v | quote }}
{{- end }}
{{- end -}}
{{- define "sutra.envFrom" -}}
- secretRef:
    name: {{ include "sutra.secretName" . }}
{{- end -}}
