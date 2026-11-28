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
COPY services/leaderboard/package.json ./services/leaderboard/package.json

RUN pnpm install --frozen-lockfile

COPY services/leaderboard/src ./services/leaderboard/src
COPY services/leaderboard/tsconfig.json services/leaderboard/tsconfig.build.json ./services/leaderboard/
RUN pnpm --filter @gg/leaderboard build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY patches ./patches
COPY apps/aviator-crash/security-patches ./apps/aviator-crash/security-patches
COPY services/leaderboard/package.json ./services/leaderboard/package.json

# the builder already installed this service's dependencies; the runtime
# stage takes that install with it, so `dist` can resolve them
COPY --from=builder /app ./

ENV NODE_ENV=production
ENV PORT=3020

EXPOSE 3020

CMD ["node", "--import", "tsx", "services/leaderboard/dist/index.js"]
