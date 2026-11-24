# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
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
COPY services/game-engine/package.json ./services/game-engine/package.json

# the builder already installed this service's dependencies; the runtime
# stage takes that install with it, so `dist` can resolve them
COPY --from=builder /app ./

ENV NODE_ENV=production
ENV PORT=3018

# Node images default to root; drop privileges before starting the service.
USER node
EXPOSE 3018

CMD ["node", "--import", "tsx", "services/game-engine/dist/index.js"]
