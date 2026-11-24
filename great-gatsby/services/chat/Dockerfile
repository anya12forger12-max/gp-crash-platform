# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/chat/package.json ./services/chat/package.json

RUN pnpm install --frozen-lockfile

COPY services/chat/src ./services/chat/src
RUN pnpm --filter @gg/chat build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/chat/package.json ./services/chat/package.json

RUN pnpm install --frozen-lockfile --prod

COPY --from=builder /app/services/chat/dist ./dist

ENV NODE_ENV=production
ENV PORT=3016

# Node images default to root; drop privileges before starting the service.
USER node
EXPOSE 3016

CMD ["node", "--import", "tsx", "great-gatsby/services/chat/dist/index.js"]
