# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/codenames/package.json ./services/codenames/package.json

RUN pnpm install --frozen-lockfile

COPY services/codenames/src ./services/codenames/src
RUN pnpm --filter @gg/codenames build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/codenames/package.json ./services/codenames/package.json

RUN pnpm install --frozen-lockfile --prod

COPY --from=builder /app/services/codenames/dist ./dist

ENV NODE_ENV=production
ENV PORT=3005

EXPOSE 3005

CMD ["node", "dist/index.js"]
