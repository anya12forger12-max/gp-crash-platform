# The Great Gatsby — Technical Decisions

Date: 2026-11-07
Theme: Roaring Twenties / Great Gatsby
Platform: Web App (Standalone) + Mobile (iOS/Android)

## Tech Stack Decisions

| Layer | Choice | Rationale |
|---|---|---|
| Frontend | React Web + Vite + Capacitor | Matches spec: "React Native (or Web if you're using Capacitor)". Single codebase for web + mobile. |
| Styling | Tailwind CSS | Utility-first, fast to build themed UI (Art Deco / Gatsby aesthetic). |
| Backend | Node.js + Fastify microservices | Proven pattern from gaming-platform; fast, good TypeScript support. |
| Real-time | Socket.io | Spec: "WebSocket-based for real-time message exchange." Socket.io is the WebSocket standard for Node. |
| Auth | JWT (access + refresh) | Spec: "robust login/signup process using JWT tokens." |
| Database | PostgreSQL + Redis | Relational for users/games/chat/leaderboard; Redis for rate limiting, sessions, pub/sub. |
| API | REST + WebSocket | REST for CRUD, WebSocket/Socket.io for real-time chat and game state. |
| Language | TypeScript | Strict typing across services. |

## Service Architecture (microservices)

| Service | Responsibility | Port |
|---|---|---|
| api-gateway | Request routing, auth verification, rate limiting | 8080 |
| auth | User registration, login, JWT issue/verify, profile | 3001 |
| chat | Real-time chat rooms, direct messages, presence | 3002 |
| game-engine | Game session orchestration, turn/round state | 3003 |
| pictionary | Pictionary game logic (drawing, guessing, scoring) | 3004 |
| codenames | Codenames game logic (spymaster, guesses, team scoring) | 3005 |
| gin-rummy | Gin Rummy game logic (draw, discard, meld, knock) | 3006 |
| leaderboard | High scores, player rankings, achievements | 3007 |
| realtime | WebSocket/Socket.io server for chat + game events | 3008 |

## Database Schema (PostgreSQL)

| Table | Purpose |
|---|---|
| users | id, username, email, password_hash, avatar_url, created_at |
| game_sessions | id, game_type, status, host_id, created_at, ended_at |
| game_players | session_id, user_id, joined_at, score |
| chat_messages | id, session_id, user_id, content, created_at |
| leaderboard | user_id, total_score, rank, updated_at |
| achievements | id, user_id, achievement_type, unlocked_at |

## Deferred (per spec, not in v1)

- Social media login (Facebook/Instagram) — "if you have partnerships" — not yet
- Marketing & promotion — post-launch
- Real-device testing — post-build

## Next Engineering Steps

1. `services/auth` — registration, login, JWT issue/verify
2. `services/chat` — Socket.io chat rooms
3. `services/game-engine` — session orchestration
4. `apps/web` — React + Vite frontend (landing, login, game screens, chat, leaderboard)
