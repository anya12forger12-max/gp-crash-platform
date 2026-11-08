# The Great Gatsby

A real-time multiplayer chat + gaming platform with a Roaring Twenties / Great Gatsby theme.

## Tech Stack

- **Frontend**: React Web + Vite + Capacitor (web + iOS/Android)
- **Backend**: Node.js + Fastify microservices
- **Real-time**: Socket.io (WebSocket)
- **Auth**: JWT (access + refresh tokens)
- **Database**: PostgreSQL + Redis
- **Language**: TypeScript

## Services

| Service | Port | Responsibility |
|---|---|---|
| api-gateway | 8080 | Routing, auth verification, rate limiting |
| auth | 3001 | Registration, login, JWT, profile |
| chat | 3002 | Real-time chat rooms, direct messages |
| game-engine | 3003 | Game session orchestration |
| pictionary | 3004 | Pictionary game logic |
| codenames | 3005 | Codenames game logic |
| gin-rummy | 3006 | Gin Rummy game logic |
| leaderboard | 3007 | High scores, rankings, achievements |
| realtime | 3008 | WebSocket server for chat + game events |

## Getting Started

```bash
# Install dependencies
pnpm install

# Start all services
pnpm dev

# Run tests
pnpm test
```

## Database

PostgreSQL + Redis. See `docs/DECISIONS.md` for the full schema.

## Theme

Art Deco / Great Gatsby aesthetic — gold, black, cream, geometric patterns, 1920s typography.
