# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
# Some hosts resolve the npm registry to AAAA records with no IPv6 route;
# force IPv4 for corepack/npm during image builds.
ENV NODE_OPTIONS=--dns-result-order=ipv4first
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY patches ./patches
COPY apps/aviator-crash/security-patches ./apps/aviator-crash/security-patches
COPY services/game-engine/package.json ./services/game-engine/package.json

RUN pnpm install --frozen-lockfile

COPY services/game-engine/src ./services/game-engine/src
COPY services/game-engine/tsconfig.json services/game-engine/tsconfig.build.json ./services/game-engine/
RUN pnpm --filter @gg/game-engine build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY patches ./patches
COPY apps/aviator-crash/security-patches ./apps/aviator-crash/security-patches
COPY services/game-engine/package.json ./services/game-engine/package.json

# the builder already installed this service's dependencies; the runtime
# stage takes that install with it, so `dist` can resolve them
COPY --from=builder /app ./

ENV NODE_ENV=production
ENV PORT=3018

EXPOSE 3018

CMD ["node", "--import", "tsx", "services/game-engine/dist/index.js"]
