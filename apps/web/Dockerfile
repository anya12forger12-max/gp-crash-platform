# Build the unified GP player SPA from the pnpm workspace, then serve it through
# nginx with same-origin gateway routes for REST and realtime traffic.
FROM node:20-alpine AS build
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml tsconfig.base.json .npmrc ./
COPY patches ./patches
COPY apps/aviator-crash/security-patches ./apps/aviator-crash/security-patches
COPY packages ./packages
COPY apps/web ./apps/web
RUN corepack enable && pnpm install --frozen-lockfile --filter @gp/web...
RUN pnpm --filter @gp/web build

FROM nginx:1.27-alpine
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=5s --retries=12 \
  CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
