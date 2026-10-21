# Build (from the repo root):
#   docker build -f apps/agent/Dockerfile -t jigyasuchouhan/monitor-agent:latest .
#   docker push jigyasuchouhan/monitor-agent:latest
# This produces a single portable image — every monitored server only ever needs
# `docker pull jigyasuchouhan/monitor-agent:latest` plus apps/agent/docker-compose.yml.
# It never needs the Monitor repo checked out.

FROM node:20-alpine AS builder
WORKDIR /repo
COPY tsconfig.json ./tsconfig.json
COPY apps/agent/tsconfig.json apps/agent/tsconfig.json
COPY apps/agent/src apps/agent/src
RUN npm install --no-save typescript@5 @types/node@20 && npx tsc -p apps/agent/tsconfig.json

FROM node:20-alpine
# docker-cli: lets the agent inspect the HOST's containers/images/networks/volumes
# through the mounted socket. procps + coreutils: `free`/`df` for host memory/disk stats.
# util-linux: provides nsenter, used to run systemctl against the HOST's real init (PID 1) when
# MONITOR_SYSTEMD_VIA_NSENTER=true — see docker-compose.yml for the opt-in trust trade-off.
RUN apk add --no-cache docker-cli procps coreutils util-linux
WORKDIR /app
COPY --from=builder /repo/apps/agent/dist/*.js ./
ENV MONITOR_CREDENTIAL_PATH=/var/lib/monitor-agent/credential
ENV MONITOR_DISK_PATH=/hostfs
VOLUME ["/var/lib/monitor-agent"]
ENTRYPOINT ["node", "index.js"]
