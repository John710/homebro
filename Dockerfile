# HomeBro вЂ” a tiny standalone image for a remote host (for example a Raspberry Pi).
# It serves host metrics and a token-protected read-only Docker API facade; see README.md.
#   docker build -t ghcr.io/john710/homebro:latest .

FROM node:26-alpine3.25 AS node-runtime

FROM alpine:3.25
RUN apk upgrade --no-cache && apk add --no-cache ca-certificates libatomic libstdc++
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
ARG SOURCE_REVISION=
LABEL org.opencontainers.image.revision=$SOURCE_REVISION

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

# Use the same trimmed/default port as startup. The public liveness probe needs no token.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "const port=process.env.AGENT_PORT?.trim()||'9101';fetch('http://127.0.0.1:'+port+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "/app/server.mjs"]
