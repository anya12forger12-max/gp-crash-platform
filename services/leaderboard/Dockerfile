# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY patches ./patches
COPY services/leaderboard/package.json ./services/leaderboard/package.json

RUN pnpm install --frozen-lockfile

COPY services/leaderboard/src ./services/leaderboard/src
# deploy.sh runs node-pg-migrate inside the image; the migrations must ship with it.
COPY services/leaderboard/migrations ./services/leaderboard/migrations
COPY services/leaderboard/tsconfig.json services/leaderboard/tsconfig.build.json ./services/leaderboard/
RUN pnpm --filter @gg/leaderboard build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/leaderboard/package.json ./services/leaderboard/package.json

# the builder already installed this service's dependencies; the runtime
# stage takes that install with it, so `dist` can resolve them
COPY --from=builder /app ./

ENV NODE_ENV=production
ENV PORT=3020

USER node

EXPOSE 3020

HEALTHCHECK CMD wget -qO- http://127.0.0.1:3020/health || exit 1
CMD ["node", "--import", "tsx", "services/leaderboard/dist/index.js"]
