FROM node:20-alpine AS build
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY services/auth ./services/auth
RUN corepack enable && pnpm install --frozen-lockfile --filter @gp/auth-service...
RUN pnpm --filter @gp/auth-service build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app ./
# Runtime needs the workspace package sources that @gp/* main fields point at.
COPY --from=build /app/node_modules ./node_modules
USER node
EXPOSE 3001
HEALTHCHECK CMD wget -qO- http://localhost:3001/health || exit 1
CMD ["node", "--import", "tsx", "services/auth/dist/index.js"]