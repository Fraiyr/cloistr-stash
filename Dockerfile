# --- Stage 1: build the React web UI (Vite) ---
FROM node:22.23.3-alpine AS web-builder

WORKDIR /web

# @cloistr scope resolves from the
# aegis npm registry (anonymous read works; CI passes NPM_TOKEN=CI_JOB_TOKEN
# for authenticated pulls, matching the other Cloistr frontends).
# web/ is an npm workspace root; packages/stash-core is the React-free data layer
# the app imports.
COPY web/ ./
ARG NPM_TOKEN=""
RUN if [ -n "$NPM_TOKEN" ]; then \
      echo "//git.coldforge.xyz/api/v4/projects/44/packages/npm/:_authToken=${NPM_TOKEN}" >> .npmrc; \
    fi

# Build the app -> /web/dist.
# One RUN on purpose: the CI builder (kaniko) stores a copy of what every RUN
# leaves behind, also in stages that are thrown away. So install, build and delete
# the packages in the same RUN.
RUN npm ci && \
    npm run build && \
    rm -rf ~/.npm node_modules packages/*/node_modules

# --- Stage 2: build the Go server ---
FROM golang:1.27-alpine AS go-builder

WORKDIR /app
RUN apk add --no-cache git make

# Private Cloistr Go modules live on git.aegis-hq.xyz
ENV GOPRIVATE=git.aegis-hq.xyz
ENV GOINSECURE=git.aegis-hq.xyz

COPY go.mod go.sum ./
COPY cmd/ cmd/
COPY internal/ internal/
# Build identity for /version.json. The shared kaniko template passes all three ARGs.
# -require fails the build rather than ship a binary that cannot name its
# commit (.git is excluded by .dockerignore, so git cannot stand in for CI).
ARG CI_COMMIT_SHA
ARG CI_COMMIT_REF_NAME
ARG CI_PIPELINE_ID
# One RUN on purpose, as in the web stage: the Go build cache and the downloaded
# modules are deleted before the CI builder stores a copy.
RUN export GOCACHE=/tmp/go-build && \
    go mod download && \
    LDF=$(go run git.aegis-hq.xyz/coldforge/cloistr-common/buildinfo/ldflags -require) && \
    go build -ldflags "-w -s $LDF" -o coldforge-drive ./cmd/server && \
    rm -rf "$GOCACHE" "$(go env GOMODCACHE)"

# --- Stage 3: runtime ---
FROM alpine:latest

WORKDIR /app
RUN apk add --no-cache ca-certificates wget

# Go server binary
COPY --from=go-builder /app/coldforge-drive .

# Built web UI (Vite output). The Go server serves this with SPA fallback.
COPY --from=web-builder /web/dist /app/web

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:8080/health || exit 1

CMD ["./coldforge-drive", "-config", "/app/config.yml", "-web", "/app/web"]
