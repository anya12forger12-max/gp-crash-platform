# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/game-engine/package.json ./services/game-engine/package.json

RUN pnpm install --frozen-lockfile

COPY services/game-engine/src ./services/game-engine/src
RUN pnpm --filter @gg/game-engine build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/game-engine/package.json ./services/game-engine/package.json

RUN pnpm install --frozen-lockfile --prod

COPY --from=builder /app/services/game-engine/dist ./dist

ENV NODE_ENV=production
ENV PORT=3018

# Node images default to root; drop privileges before starting the service.
USER node
EXPOSE 3018

CMD ["node", "--import", "tsx", "great-gatsby/services/game-engine/dist/index.js"]
