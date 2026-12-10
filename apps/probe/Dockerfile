# Remote probe location. Build from the repo root:
#   docker build -f apps/probe/Dockerfile -t monitor-probe:latest .
FROM node:22-alpine AS builder
WORKDIR /repo
COPY tsconfig.json ./tsconfig.json
COPY apps/probe/tsconfig.json apps/probe/tsconfig.json
COPY apps/probe/src apps/probe/src
COPY apps/worker/src apps/worker/src
RUN npm install --no-save typescript@5 @types/node@22 @types/pg undici && npx tsc -p apps/probe/tsconfig.json

FROM node:22-alpine
WORKDIR /app
RUN npm install --omit=dev --no-save undici && npm cache clean --force
COPY --from=builder /repo/apps/probe/dist ./
RUN mkdir -p /var/lib/monitor-probe && chown node:node /var/lib/monitor-probe
ENV MONITOR_CREDENTIAL_PATH=/var/lib/monitor-probe/credential
VOLUME ["/var/lib/monitor-probe"]
USER node
ENTRYPOINT ["node", "probe/src/index.js"]
