FROM node:20-alpine AS build
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY services/referral ./services/referral
RUN corepack enable && pnpm install --frozen-lockfile --filter @gp/referral-service...
RUN pnpm --filter @gp/referral-service build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app ./
COPY --from=build /app/node_modules ./node_modules
USER node
EXPOSE 3008
HEALTHCHECK CMD wget -qO- http://localhost:3008/health || exit 1
CMD ["node", "--import", "tsx", "services/referral/dist/index.js"]
