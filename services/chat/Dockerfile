# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY patches ./patches
COPY services/chat/package.json ./services/chat/package.json

RUN pnpm install --frozen-lockfile

COPY services/chat/src ./services/chat/src
# deploy.sh runs node-pg-migrate inside the image; the migrations must ship with it.
COPY services/chat/migrations ./services/chat/migrations
COPY services/chat/tsconfig.json services/chat/tsconfig.build.json ./services/chat/
RUN pnpm --filter @gg/chat build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/chat/package.json ./services/chat/package.json

# the builder already installed this service's dependencies; the runtime
# stage takes that install with it, so `dist` can resolve them
COPY --from=builder /app ./

ENV NODE_ENV=production
ENV PORT=3016

USER node

EXPOSE 3016

HEALTHCHECK CMD wget -qO- http://127.0.0.1:3016/health || exit 1
CMD ["node", "--import", "tsx", "services/chat/dist/index.js"]
