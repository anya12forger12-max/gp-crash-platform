# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/chat/package.json ./services/chat/package.json

RUN pnpm install --frozen-lockfile

COPY services/chat/src ./services/chat/src
COPY services/chat/tsconfig.json services/chat/tsconfig.build.json ./services/chat/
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

EXPOSE 3016

CMD ["node", "dist/index.js"]
