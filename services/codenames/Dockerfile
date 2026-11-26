# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY patches ./patches
COPY services/codenames/package.json ./services/codenames/package.json

RUN pnpm install --frozen-lockfile

COPY services/codenames/src ./services/codenames/src
# deploy.sh runs node-pg-migrate inside the image; the migrations must ship with it.
COPY services/codenames/migrations ./services/codenames/migrations
COPY services/codenames/tsconfig.json services/codenames/tsconfig.build.json ./services/codenames/
RUN pnpm --filter @gg/codenames build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/codenames/package.json ./services/codenames/package.json

# the builder already installed this service's dependencies; the runtime
# stage takes that install with it, so `dist` can resolve them
COPY --from=builder /app ./

ENV NODE_ENV=production
ENV PORT=3017

USER node

EXPOSE 3017

HEALTHCHECK CMD wget -qO- http://127.0.0.1:3017/health || exit 1
CMD ["node", "--import", "tsx", "services/codenames/dist/index.js"]
