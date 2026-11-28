FROM node:20-alpine AS build
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY patches ./patches
COPY apps/aviator-crash/security-patches ./apps/aviator-crash/security-patches
COPY packages ./packages
COPY services/personalization ./services/personalization
RUN corepack enable && pnpm install --frozen-lockfile --filter @gp/personalization-service...
RUN pnpm --filter @gp/personalization-service build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
# Pin the port so healthcheck, EXPOSE and the gateway URL cannot drift apart.
ENV PORT=3023
COPY --from=build /app ./
COPY --from=build /app/node_modules ./node_modules
USER node
EXPOSE 3023
# 127.0.0.1, not localhost: Alpine resolves localhost to ::1 and the server
# binds IPv4, which leaves the container permanently unhealthy.
HEALTHCHECK CMD wget -qO- http://127.0.0.1:3023/health || exit 1
CMD ["node", "--import", "tsx", "services/personalization/dist/index.js"]
