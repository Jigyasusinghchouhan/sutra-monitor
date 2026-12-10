# Static, distroless collector image. Build from the repo root:
#   docker buildx build --platform linux/amd64,linux/arm64 -f apps/k8s-collector/Dockerfile -t <registry>/sutra-k8s-collector:0.1.0 --push apps/k8s-collector
FROM golang:1.23-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY *.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/sutra-k8s-collector .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/sutra-k8s-collector /sutra-k8s-collector
USER 65532:65532
ENTRYPOINT ["/sutra-k8s-collector"]
