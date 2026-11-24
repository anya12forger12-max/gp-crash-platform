# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/pictionary/package.json ./services/pictionary/package.json

RUN pnpm install --frozen-lockfile

COPY services/pictionary/src ./services/pictionary/src
COPY services/pictionary/tsconfig.json services/pictionary/tsconfig.build.json ./services/pictionary/
RUN pnpm --filter @gg/pictionary build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/pictionary/package.json ./services/pictionary/package.json

# the builder already installed this service's dependencies; the runtime
# stage takes that install with it, so `dist` can resolve them
COPY --from=builder /app ./

ENV NODE_ENV=production
ENV PORT=3021

# Node images default to root; drop privileges before starting the service.
USER node
EXPOSE 3021

CMD ["node", "--import", "tsx", "services/pictionary/dist/index.js"]
