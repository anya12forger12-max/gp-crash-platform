# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/pictionary/package.json ./services/pictionary/package.json

RUN pnpm install --frozen-lockfile

COPY services/pictionary/src ./services/pictionary/src
RUN pnpm --filter @gg/pictionary build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/pictionary/package.json ./services/pictionary/package.json

RUN pnpm install --frozen-lockfile --prod

COPY --from=builder /app/services/pictionary/dist ./dist

ENV NODE_ENV=production
ENV PORT=3021

# Node images default to root; drop privileges before starting the service.
USER node
EXPOSE 3021

CMD ["node", "--import", "tsx", "great-gatsby/services/pictionary/dist/index.js"]
