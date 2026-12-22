# Production image for the imported Aviator client.
#
# The client has no platform JWT: it calls the gateway's legacy /api/* history
# routes and opens a Socket.IO connection at /socket.io. Those paths are baked
# from REACT_APP_API_URL at BUILD time, so build with an empty origin and let
# nginx proxy them to the gateway on the compose network. That keeps every
# browser request same-origin and the service token server-side.
# Node 22 (matching CI): the css-what >=8.1.0 override is ESM-only, and the
# CJS css-select 4.3 in the svgo chain loads it via require(esm), which needs
# Node >=20.19 / >=22.12. Pinning 22 keeps the image build deterministic.
FROM node:22-bookworm-slim AS build
# Some hosts resolve the npm registry to AAAA records with no IPv6 route;
# force IPv4 for corepack/npm during image builds.
ENV NODE_OPTIONS=--dns-result-order=ipv4first

WORKDIR /app
COPY package.json package-lock.json .npmrc ./
# npm needs the local patched elliptic tarball referenced by package.json.
COPY security-patches ./security-patches
RUN npm ci --no-audit --no-fund

COPY . .
ARG REACT_APP_API_URL=""
ENV REACT_APP_API_URL=${REACT_APP_API_URL} \
    GENERATE_SOURCEMAP=false \
    CI=true
RUN npm run build

FROM nginx:1.27-alpine
COPY --from=build /app/build /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=5s --retries=12 \
  CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
