FROM node:20-alpine AS build
# Some hosts resolve the npm registry to AAAA records with no IPv6 route;
# force IPv4 for corepack/npm during image builds.
ENV NODE_OPTIONS=--dns-result-order=ipv4first
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY patches ./patches
COPY apps/aviator-crash/security-patches ./apps/aviator-crash/security-patches
COPY packages ./packages
COPY services/promotions ./services/promotions
RUN corepack enable && pnpm install --frozen-lockfile --filter @gp/promotions-service...
# build THIS service, not a copy-pasted peer: the artifact started below has to
# be produced inside this image.
RUN pnpm --filter @gp/promotions-service build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
# pin PORT to the healthcheck and EXPOSE value; the @gp/config default (3000)
# collides with nothing here but would make the probe point at the wrong port.
ENV PORT=3022
COPY --from=build /app ./
COPY --from=build /app/node_modules ./node_modules
USER node
EXPOSE 3022
# 127.0.0.1, not localhost: on Alpine localhost resolves to ::1 only and the
# server binds IPv4, so the named form fails and the container restart-loops.
HEALTHCHECK CMD wget -qO- http://127.0.0.1:3022/health || exit 1
CMD ["node", "--import", "tsx", "services/promotions/dist/index.js"]
