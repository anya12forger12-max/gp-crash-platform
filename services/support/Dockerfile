FROM node:20-alpine AS build
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY services/support ./services/support
RUN corepack enable && pnpm install --frozen-lockfile --filter @gp/support-service...
RUN pnpm --filter @gp/support-service build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3013
COPY --from=build /app ./
COPY --from=build /app/node_modules ./node_modules
USER node
EXPOSE 3013
HEALTHCHECK CMD wget -qO- http://127.0.0.1:3013/health || exit 1
CMD ["node", "--import", "tsx", "services/support/dist/index.js"]
