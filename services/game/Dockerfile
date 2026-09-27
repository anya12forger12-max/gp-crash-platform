FROM node:20-alpine AS build
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY services/game ./services/game
RUN corepack enable && pnpm install --frozen-lockfile --filter @gp/game-service...
RUN pnpm --filter @gp/game-service build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app ./
COPY --from=build /app/node_modules ./node_modules
USER node
EXPOSE 3003
HEALTHCHECK CMD wget -qO- http://localhost:3003/health || exit 1
CMD ["node", "--import", "tsx", "services/game/dist/index.js"]