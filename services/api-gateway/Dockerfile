FROM node:20-alpine AS build
# Some hosts resolve the npm registry to AAAA records with no IPv6 route;
# force IPv4 for corepack/npm during image builds.
ENV NODE_OPTIONS=--dns-result-order=ipv4first
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY patches ./patches
COPY apps/aviator-crash/security-patches ./apps/aviator-crash/security-patches
COPY packages ./packages
# /docs merges every service's openapi.yaml at runtime, so the image needs all
# of them, not just the gateway's own source.
COPY services ./services
RUN corepack enable && pnpm install --frozen-lockfile --filter @gp/api-gateway...
# build THIS service. The previous images ran `pnpm --filter <other> build`, so
# the artifact this container starts was never produced inside it.
RUN pnpm --filter @gp/api-gateway build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
# services that inherit PORT from @gp/config default to 3000, which collides on a
# shared host; pin it so the healthcheck and EXPOSE cannot drift from reality
ENV PORT=8080
COPY --from=build /app ./
COPY --from=build /app/node_modules ./node_modules
USER node
EXPOSE 8080
# # 127.0.0.1, not `localhost`: on Alpine `localhost` resolves to ::1 only, and
# the server binds IPv4, so the named form fails and the container is marked
# unhealthy forever while serving perfectly -- a restart loop in any
# orchestrator that gates on health.
# The gateway serves /v1/health. Probing /health instead hits the auth hook and
# 401s forever, so the container is marked unhealthy while serving perfectly.
HEALTHCHECK CMD wget -qO- http://127.0.0.1:8080/v1/health || exit 1
CMD ["node", "--import", "tsx", "services/api-gateway/dist/index.js"]
