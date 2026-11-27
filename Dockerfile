# Factory image for the personal (and any init-mode) container. Side-box image stays under container/.
# Build: docker build -t swf:local .
# Smoke:  npm run image:smoke

FROM node:22-bookworm-slim AS build
WORKDIR /build
COPY package.json package-lock.json .npmrc ./
# node-pty publishes macOS and Windows prebuilds only, so the image compiles the native module.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build \
 && npm prune --omit=dev

FROM node:22-bookworm-slim
RUN groupadd --gid 10001 swf \
 && useradd --uid 10001 --gid swf --home-dir /data --shell /usr/sbin/nologin swf \
 && mkdir -p /data /opt/swf \
 && chown swf:swf /data
WORKDIR /opt/swf
COPY --from=build --chown=root:root /build/package.json /build/package-lock.json ./
COPY --from=build --chown=root:root /build/node_modules ./node_modules
COPY --from=build --chown=root:root /build/server ./server
COPY --from=build --chown=root:root /build/shared ./shared
COPY --from=build --chown=root:root /build/client/dist ./client/dist
COPY --from=build --chown=root:root /build/integrations ./integrations
COPY --from=build --chown=root:root /build/harness_engineering ./harness_engineering
COPY --from=build --chown=root:root /build/templates ./templates
COPY --from=build --chown=root:root /build/docs/repo-orient ./docs/repo-orient
COPY --from=build --chown=root:root /build/test/fixtures/operations ./test/fixtures/operations
COPY --from=build --chown=root:root /build/scripts/factory-entrypoint.mjs ./scripts/factory-entrypoint.mjs
RUN touch .swf-immutable
USER swf
ENV SWF_ROOT=/data \
    PORT=4900 \
    NODE_ENV=production \
    HOME=/data
EXPOSE 4900
VOLUME ["/data"]
ENTRYPOINT ["node", "scripts/factory-entrypoint.mjs"]
