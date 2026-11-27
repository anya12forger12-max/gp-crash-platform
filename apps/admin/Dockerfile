# syntax=docker/dockerfile:1
# Static admin dashboard. It is only reachable on the internal admin host/VPN.
FROM node:20-alpine AS builder
WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY patches ./patches
COPY packages ./packages
COPY apps/admin ./apps/admin
RUN pnpm install --frozen-lockfile --filter @gp/admin...

ARG VITE_API_URL=https://api.example.invalid
ENV VITE_API_URL=$VITE_API_URL
RUN pnpm --filter @gp/admin build

FROM nginx:1.27-alpine
COPY --from=builder /app/apps/admin/dist /usr/share/nginx/html
COPY apps/admin/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
HEALTHCHECK CMD wget -qO- http://127.0.0.1:80/ || exit 1
