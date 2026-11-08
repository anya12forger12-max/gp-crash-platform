# Deployment Guide

The Great Gatsby platform is deployed as a set of Docker containers orchestrated by Docker Compose.

## Architecture

```
┌─────────────────┐      ┌─────────────────┐
│     Client      │──────►   API Gateway   │
│  (Web Browser)  │      (port 8080)        │
└─────────────────┘      └────────┬────────┘
                                 │
        ┌──────────┬─────────────┼─────────────┬──────────┐
        ▼          ▼             ▼             ▼          ▼
    ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐
    │  auth   │ │  chat   │ │game-eng │ │ pictionary│ │ codenames│
    │(3001)   │ │(3002)   │ │(3003)   │ │(3004)   │ │(3005)   │
    └─────────┘ └─────────┘ └─────────┘ └─────────┘ └─────────┘
                                 │
        ┌──────────┐ ┌─────────┐
        ▼          ▼             │
    ┌─────────┐ ┌─────────┐      │
    │gin-rummy│ │leaderboard│      │
    │(3006)   │ │(3007)   │      │
    └─────────┘ └─────────┘      │
                                 ▼
                           ┌─────────┐
                           │realtime │
                           │(3008)   │
                           └─────────┘
                                 │
              ┌──────────┬────────┴─────────┐
              ▼          ▼                  ▼
         ┌─────────┐ ┌─────────┐      ┌─────────┐
         │ postgres│ │  redis  │      │   web   │
         │ (5432)  │ │ (6379)  │      │(5173)   │
         └─────────┘ └─────────┘      └─────────┘
```

## Prerequisites

- Docker 20.10+
- Docker Compose v2+
- At least 2GB RAM available for Docker

## Quick Start

### 1. Clone and configure

```bash
cd /home/anya/coffee/great-gatsby

# Copy environment template
cp .env.example .env

# Edit .env with your secure values (especially JWT secrets)
nano .env
```

### 2. Build and start all services

```bash
# Build all service images and start containers
docker compose up --build -d

# Check that all services are running
docker compose ps
```

### 3. Verify the deployment

```bash
# Check gateway health
curl http://localhost:8080/v1/health

# Check individual services
curl http://localhost:3001/v1/auth/health  # if health endpoint added
curl http://localhost:3002/v1/chat/rooms
curl http://localhost:3003/v1/game/sessions
```

### 4. Access the frontend

Open your browser to: http://localhost:5173

## Service Ports

| Service | Port | Description |
|---------|------|-------------|
| api-gateway | 8080 | Main entry point, routes to all services |
| auth | 3001 | User registration, login, JWT management |
| chat | 3002 | Chat rooms and message history |
| game-engine | 3003 | Game session orchestration |
| pictionary | 3004 | Pictionary game service |
| codenames | 3005 | Codenames game service |
| gin-rummy | 3006 | Gin Rummy game service |
| leaderboard | 3007 | High scores and player statistics |
| realtime | 3008 | WebSocket server for chat + game events |
| web | 5173 | Frontend SPA |
| postgres | 5432 | Database |
| redis | 6379 | Caching and session store |

## Environment Variables

Create a `.env` file in the project root (see `.env.example`):

| Variable | Description | Default |
|----------|-------------|---------|
| `AUTH_JWT_ACCESS_SECRET` | Secret for signing JWT access tokens | *required* |
| `AUTH_JWT_REFRESH_SECRET` | Secret for signing JWT refresh tokens | *required* |
| `VITE_API_URL` | Frontend API base URL | `http://localhost:8080` |

**Important:** Change the JWT secrets in production. Never use the default values.

## Database Migrations

Each service manages its own database schema via `node-pg-migrate` migrations. Migrations run automatically on service startup (via the service's `start` script) or can be run manually:

```bash
# Run migrations for a specific service
docker compose exec auth npx node-pg-migrate -m services/auth/migrations -t pgm_migrations --schema auth up
```

## Scaling

Stateless services can be scaled horizontally:

```bash
docker compose up --scale api-gateway=3 --scale chat=2 -d
```

Note: PostgreSQL and Redis are single-instance in this setup. For production, use managed services (RDS, ElastiCache, etc.).

## Production Considerations

### 1. Secrets Management

Never commit `.env` with real secrets. Use Docker secrets, Kubernetes secrets, or a secrets manager:

```bash
# Example with Docker secrets
echo "my-secure-jwt-secret" | docker secret create auth_jwt_access_secret -
```

Then reference in docker-compose:
```yaml
secrets:
  - auth_jwt_access_secret
```

### 2. TLS/HTTPS

Terminate TLS at a reverse proxy (nginx, Traefik, or cloud load balancer) in front of the API gateway:

```yaml
# Example nginx config snippet
server {
    listen 443 ssl;
    server_name api.example.com;
    ssl_certificate /etc/nginx/certs/fullchain.pem;
    ssl_certificate_key /etc/nginx/certs/privkey.pem;
    location / {
        proxy_pass http://api-gateway:8080;
    }
}
```

### 3. Resource Limits

Add resource limits to prevent runaway containers:

```yaml
services:
  api-gateway:
    deploy:
      resources:
        limits:
          cpus: '0.5'
          memory: 512M
        reservations:
          cpus: '0.25'
          memory: 256M
```

### 4. Health Checks

All services include health checks. Docker Compose will restart unhealthy containers:

```bash
docker compose inspect --format='{{.State.Health.Status}}' great-gatsby-auth-1
```

## Troubleshooting

### Service won't start

Check logs:
```bash
docker compose logs <service-name>
```

Common issues:
- Wrong `DATABASE_URL` or `REDIS_URL` → check postgres/redis are healthy
- JWT secret too short → must be at least 32 characters
- Port already in use → change the port mapping in docker-compose.yml

### Frontend can't reach API

Ensure `VITE_API_URL` is set correctly in `.env`:
```
VITE_API_URL=http://localhost:8080
```

Or if running in Docker, the frontend container proxies to `api-gateway:8080` internally.

### Database connection refused

Wait for postgres to be healthy:
```bash
docker compose logs postgres
# Should show: database system is ready to accept connections
```

## Production Deployment

For production, consider:

1. **Use managed services** - AWS RDS for PostgreSQL, AWS ElastiCache for Redis
2. **Use a container orchestrator** - Kubernetes, ECS, or Docker Swarm
3. **Add TLS termination** - nginx/Traefik with Let's Encrypt certificates
4. **Add monitoring** - Prometheus + Grafana for metrics, ELK for logs
5. **Set up CI/CD** - GitHub Actions to build and push images on push to main
6. **Pin image versions** - Use specific digests instead of `node:20-alpine`

## CI/CD Example (GitHub Actions)

```yaml
name: Deploy
on:
  push:
    branches: [main]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Build and push images
        run: |
          docker compose build
          docker compose push
      - name: Deploy
        run: |
          docker compose up -d
```
