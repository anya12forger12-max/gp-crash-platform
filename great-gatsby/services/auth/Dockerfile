# syntax=docker/dockerfile:1
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app

# Enable corepack and install pnpm
RUN corepack enable

# Copy workspace manifest files for dependency installation
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/auth/package.json ./services/auth/package.json

# Install dependencies (workspace-aware)
RUN pnpm install --frozen-lockfile

# Copy source code and build
COPY services/auth/src ./services/auth/src
RUN pnpm --filter @gg/auth build

# Runtime stage
FROM node:20-alpine
WORKDIR /app

# Enable corepack
RUN corepack enable

# Copy workspace manifest files for production install
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY services/auth/package.json ./services/auth/package.json

# Install production dependencies only
RUN pnpm install --frozen-lockfile --prod

# Copy built output from builder
COPY --from=builder /app/services/auth/dist ./dist

# Set production environment
ENV NODE_ENV=production
ENV PORT=3001

# Node images default to root; drop privileges before starting the service.
USER node
EXPOSE 3001

# Run the built service (tsc output is plain JS, no tsx needed at runtime)
CMD ["node", "dist/index.js"]
