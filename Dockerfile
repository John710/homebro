# HomeBro — a tiny standalone image for a remote host (for example a Raspberry Pi).
# It serves host metrics and a token-protected read-only Docker API facade; see README.md.
#   docker build -t ghcr.io/john710/homebro:latest .

FROM node:26-alpine

WORKDIR /app
ENV NODE_ENV=production

# The agent has no npm dependencies: only its single source file is needed.
COPY server.mjs /app/server.mjs

# Run as a non-root user; the agent never writes to disk.
RUN addgroup -S agent && adduser -S -G agent agent
USER agent

EXPOSE 9101

# Busybox wget is already part of alpine, so the healthcheck needs no extra tooling. The token
# travels in the header when one is set (with no token the agent is open anyway, and an empty
# bearer value is simply ignored by it).
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD-SHELL wget -qO- --header="Authorization: Bearer ${AGENT_TOKEN:-}" http://127.0.0.1:9101/health || exit 1

CMD ["node", "/app/server.mjs"]
