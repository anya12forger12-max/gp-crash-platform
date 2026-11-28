# Static admin dashboard served by nginx.
#
# @gp/admin is a workspace package: building it needs the root lockfile and
# @gp/ui, so the build context is the repository root and this Dockerfile is
# referenced explicitly by compose-generate.sh and both deploy workflows.
# API calls are same-origin (/v1/admin/*); nginx proxies them to the gateway.
FROM node:20-alpine AS build
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml tsconfig.base.json .npmrc ./
COPY patches ./patches
COPY apps/aviator-crash/security-patches ./apps/aviator-crash/security-patches
COPY packages ./packages
COPY apps/admin ./apps/admin
RUN corepack enable && pnpm install --frozen-lockfile --filter @gp/admin...
RUN pnpm --filter @gp/admin build

FROM nginx:1.27-alpine
COPY --from=build /app/apps/admin/dist /usr/share/nginx/html
COPY apps/admin/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=5s --retries=12 \
  CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
