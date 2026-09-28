FROM node:20-alpine AS build
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY services/payment ./services/payment
RUN corepack enable && pnpm install --frozen-lockfile --filter @gp/payment-service...
# build THIS service. The previous images ran `pnpm --filter <other> build`, so
# the artifact this container starts was never produced inside it.
RUN pnpm --filter @gp/payment-service build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
# services that inherit PORT from @gp/config default to 3000, which collides on a
# shared host; pin it so the healthcheck and EXPOSE cannot drift from reality
ENV PORT=3006
COPY --from=build /app ./
COPY --from=build /app/node_modules ./node_modules
USER node
EXPOSE 3006
HEALTHCHECK CMD wget -qO- http://localhost:3006/health || exit 1
CMD ["node", "--import", "tsx", "services/payment/dist/index.js"]
