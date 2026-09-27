FROM node:20-alpine AS build
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY services/wallet ./services/wallet
RUN corepack enable && pnpm install --frozen-lockfile --filter @gp/wallet-service...
RUN pnpm --filter @gp/wallet-service build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app ./
COPY --from=build /app/node_modules ./node_modules
USER node
EXPOSE 3002
HEALTHCHECK CMD wget -qO- http://localhost:3002/health || exit 1
CMD ["node", "--import", "tsx", "services/wallet/dist/index.js"]