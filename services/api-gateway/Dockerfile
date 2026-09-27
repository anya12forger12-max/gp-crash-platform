FROM node:20-alpine AS build
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY services/api-gateway ./services/api-gateway
RUN corepack enable && pnpm install --frozen-lockfile --filter @gp/api-gateway...
RUN pnpm --filter @gp/api-gateway build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app ./
COPY --from=build /app/node_modules ./node_modules
USER node
EXPOSE 8080
HEALTHCHECK CMD wget -qO- http://localhost:8080/v1/health || exit 1
# tsx is required at runtime: the @gp/* workspace packages have `main: src/index.ts`
CMD ["node", "--import", "tsx", "services/api-gateway/dist/index.js"]
