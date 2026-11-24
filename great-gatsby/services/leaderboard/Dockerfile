# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/leaderboard/package.json ./services/leaderboard/package.json

RUN pnpm install --frozen-lockfile

COPY services/leaderboard/src ./services/leaderboard/src
RUN pnpm --filter @gg/leaderboard build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/leaderboard/package.json ./services/leaderboard/package.json

RUN pnpm install --frozen-lockfile --prod

COPY --from=builder /app/services/leaderboard/dist ./dist

ENV NODE_ENV=production
ENV PORT=3020

# Node images default to root; drop privileges before starting the service.
USER node
EXPOSE 3020

CMD ["node", "--import", "tsx", "great-gatsby/services/leaderboard/dist/index.js"]
