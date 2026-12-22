# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/api-gateway/package.json ./services/api-gateway/package.json

RUN pnpm install --frozen-lockfile

COPY services/api-gateway/src ./services/api-gateway/src
COPY services/api-gateway/tsconfig.build.json ./services/api-gateway/tsconfig.build.json
RUN pnpm --filter @gg/api-gateway build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/api-gateway/package.json ./services/api-gateway/package.json

RUN pnpm install --frozen-lockfile --prod

COPY --from=builder /app/services/api-gateway/dist ./dist

ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

CMD ["node", "dist/index.js"]
