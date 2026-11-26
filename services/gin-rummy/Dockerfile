# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY patches ./patches
COPY services/gin-rummy/package.json ./services/gin-rummy/package.json

RUN pnpm install --frozen-lockfile

COPY services/gin-rummy/src ./services/gin-rummy/src
# deploy.sh runs node-pg-migrate inside the image; the migrations must ship with it.
COPY services/gin-rummy/migrations ./services/gin-rummy/migrations
COPY services/gin-rummy/tsconfig.json services/gin-rummy/tsconfig.build.json ./services/gin-rummy/
RUN pnpm --filter @gg/gin-rummy build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/gin-rummy/package.json ./services/gin-rummy/package.json

# the builder already installed this service's dependencies; the runtime
# stage takes that install with it, so `dist` can resolve them
COPY --from=builder /app ./

ENV NODE_ENV=production
ENV PORT=3019

USER node

EXPOSE 3019

HEALTHCHECK CMD wget -qO- http://127.0.0.1:3019/health || exit 1
CMD ["node", "--import", "tsx", "services/gin-rummy/dist/index.js"]
