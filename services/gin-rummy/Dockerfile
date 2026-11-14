# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/gin-rummy/package.json ./services/gin-rummy/package.json

RUN pnpm install --frozen-lockfile

COPY services/gin-rummy/src ./services/gin-rummy/src
COPY services/gin-rummy/tsconfig.json services/gin-rummy/tsconfig.build.json ./services/gin-rummy/
RUN pnpm --filter @gg/gin-rummy build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/gin-rummy/package.json ./services/gin-rummy/package.json

RUN pnpm install --frozen-lockfile --prod

COPY --from=builder /app/services/gin-rummy/dist ./dist

ENV NODE_ENV=production
ENV PORT=3019

EXPOSE 3019

CMD ["node", "dist/index.js"]
