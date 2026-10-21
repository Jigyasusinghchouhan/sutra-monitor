FROM node:26-alpine@sha256:6f08a523443ddedf52941874c203475b0ad503e859ad70cb26ab8be9a517dbd5 AS dependencies
WORKDIR /app
COPY package*.json ./
RUN npm ci

FROM node:26-alpine@sha256:6f08a523443ddedf52941874c203475b0ad503e859ad70cb26ab8be9a517dbd5 AS prod-dependencies
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM node:26-alpine@sha256:6f08a523443ddedf52941874c203475b0ad503e859ad70cb26ab8be9a517dbd5 AS builder
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
RUN npm run build
RUN npm run worker:build

FROM node:26-alpine@sha256:6f08a523443ddedf52941874c203475b0ad503e859ad70cb26ab8be9a517dbd5 AS runner
WORKDIR /app
ENV NODE_ENV=production
# Next standalone binds $HOSTNAME, which Docker sets to the container id: force all interfaces so the port mapping and healthcheck work.
ENV HOSTNAME=0.0.0.0
RUN addgroup -S appgroup && adduser -S appuser -G appgroup
COPY --from=builder /app/public ./public
# apps/worker runs plain tsc output (not webpack-bundled like the Next app), so it
# needs its real npm packages on disk — Next's standalone tracing only ships what the
# web app's bundled chunks still need (e.g. nodemailer and @aws-sdk/* get inlined into
# the web build and are otherwise absent from standalone/node_modules).
COPY --from=prod-dependencies /app/node_modules ./node_modules
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/apps/worker/dist ./apps/worker/dist
COPY certs ./certs
USER appuser
EXPOSE 3000
CMD ["node", "server.js"]
