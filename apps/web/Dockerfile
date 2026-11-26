# syntax=docker/dockerfile:1
# Static player SPA. Public VITE_* values are embedded at build time; never put
# secrets here (docs/ENV.md).
FROM node:20-alpine AS builder
WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY patches ./patches
COPY packages ./packages
COPY apps/web ./apps/web
RUN pnpm install --frozen-lockfile --filter @gp/web...

ARG VITE_API_URL=https://api.example.invalid
ARG VITE_REALTIME_URL=wss://ws.example.invalid
ARG VITE_REALTIME_PATH=/ws
ARG VITE_APP_VERSION=0.1.0
ENV VITE_API_URL=$VITE_API_URL \
    VITE_REALTIME_URL=$VITE_REALTIME_URL \
    VITE_REALTIME_PATH=$VITE_REALTIME_PATH \
    VITE_APP_VERSION=$VITE_APP_VERSION
RUN pnpm --filter @gp/web build

FROM nginx:1.27-alpine
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
HEALTHCHECK CMD wget -qO- http://127.0.0.1:80/ || exit 1
