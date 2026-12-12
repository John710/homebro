# HomeBro — a tiny standalone image for a remote host (for example a Raspberry Pi).
# It serves host metrics and a token-protected read-only Docker API facade; see README.md.
#   docker build -t ghcr.io/john710/homebro:latest .

FROM node:26-alpine

WORKDIR /app
ENV NODE_ENV=production

# The version this build reports: CI passes the git tag number (with any beta
# suffix). Empty outside CI: server.mjs falls back to package.json.
ARG APP_VERSION=
ENV APP_VERSION=$APP_VERSION

# The agent has no npm dependencies: only its single source file (and the
# package.json it reads its version from) is needed.
COPY server.mjs package.json /app/

# Run as a non-root user; the agent never writes to disk.
RUN addgroup -S agent && adduser -S -G agent agent
USER agent

EXPOSE 9101

# Busybox wget is already part of alpine, so the healthcheck needs no extra tooling. /health
# answers a public liveness probe, so no token travels in the image's health history.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${AGENT_PORT:-9101}/health || exit 1

CMD ["node", "/app/server.mjs"]
