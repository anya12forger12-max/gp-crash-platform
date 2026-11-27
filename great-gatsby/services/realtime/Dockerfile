# syntax=docker/dockerfile:1
# Build stage. The workspace lockfile lives at the repository root, so `npm ci`
# in this directory could never succeed and no dist was ever built.
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/realtime/package.json ./services/realtime/package.json

RUN pnpm install --frozen-lockfile

COPY services/realtime/src ./services/realtime/src
COPY services/realtime/tsconfig.build.json ./services/realtime/tsconfig.build.json
RUN pnpm --filter @gg/realtime build

# Runtime stage: compiled JS only, no dev-only tsx loader.
FROM node:20-alpine
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/realtime/package.json ./services/realtime/package.json

RUN pnpm install --frozen-lockfile --prod

COPY --from=builder /app/services/realtime/dist ./dist

ENV NODE_ENV=production
ENV PORT=3008

EXPOSE 3008

CMD ["node", "dist/index.js"]
