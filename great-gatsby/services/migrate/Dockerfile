# syntax=docker/dockerfile:1
# One-shot migration runner for the standalone Great Gatsby stack.
FROM node:20-alpine

RUN npm install --global node-pg-migrate@7.9.0

COPY services /app/services
WORKDIR /app

# Every service uses the public schema (its DATABASE_URL has no search_path),
# so keep a separate migration table per service instead of a shared one.
CMD ["sh", "-c", "set -eu; for dir in /app/services/*/migrations; do service=$(basename \"$(dirname \"$dir\")\"); table=pgm_migrations_$(printf '%s' \"$service\" | tr '-' '_'); node-pg-migrate -m \"$dir\" -t \"$table\" up; done"]
