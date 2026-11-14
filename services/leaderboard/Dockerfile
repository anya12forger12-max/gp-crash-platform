# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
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
COPY services/leaderboard/package.json ./services/leaderboard/package.json

RUN pnpm install --frozen-lockfile --prod

COPY --from=builder /app/services/leaderboard/dist ./dist

ENV NODE_ENV=production
ENV PORT=3020

EXPOSE 3020

CMD ["node", "dist/index.js"]
