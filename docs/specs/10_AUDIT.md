Audit — Gaps Found and Fixed
Every item below was missing or incomplete in the first version. All are now part of the spec.
Backend / API (02_API.md)
| Gap | Fix |
|---|---|
| No /health and /ready defined | Added for all services |
| No password reset or change | Forgot / reset (OTP), change password, logout-all, sessions list |
| leaderboard:daily key existed but no service or endpoint owned it | History Service owns it; GET /v1/leaderboard |
| Admin user detail and dashboard had no way to fetch data from other services | Internal aggregation endpoints on History, Payment, Wallet, Realtime, Game, OTA |
| Admin dashboard could not manage OTA bundles or read the audit log | /v1/admin/bundles, /v1/admin/audit-log, force logout |
| No error code catalog | Full error code table |
| No privacy-controlled personalization store or admin analytics | Personalization Service owns player preferences and allowlisted events; the superadmin analytics proxy is RBAC-checked, aggregate-only and hash-chain audited |
Database (03_DATABASE.md)
| Gap | Fix |
|---|---|
| No table for password reset OTPs | password_resets |
| Feed and leaderboard needed usernames but events only had userId | username in events and bet_history |
| Missing Redis keys (leaderboards, chat and OTP rate limits, online users, dead-letter) | Added |
| No seed data | Seed list for games, VIP tiers, config, first admin |
Real-Time (04_REALTIME_EVENTS.md)
| Gap | Fix |
|---|---|
| Users joining mid-round had no state | round:snapshot on connect |
| Client clock drift would show wrong multipliers | time:ping / time:sync |
| Feed and chat empty on open | feed:snapshot, chat:snapshot |
| server:reconnect used in deployment but not defined | Defined |
| Suspended users stayed connected | session.revoked event → session:revoked |
| Admin live exposure socket mentioned but not specified | /admin namespace with 4 events |
| 10 ticks/sec through Redis Streams is wasteful | Ticks on Pub/Sub; rest on Streams |
| No ack format for bet actions | Socket.io acks with { ok, data | error } |
Logic (05_SERVICE_LOGIC.md)
| Gap | Fix |
|---|---|
| Multiplier formula not shared between server and client | One formula in packages/shared-types |
| Cash-out timing rule unclear | Server-time rule defined |
| Connection lifecycle undefined | 5-step lifecycle |
Frontend (06_FRONTEND.md — rewritten)
| Gap | Fix |
|---|---|
| No design system | Tokens (dark + light), typography, spacing, motion, 30+ base components in packages/ui |
| Screens listed without detail | Full route table and per-screen layout, fields, validation and behavior |
| No loading / empty / error / offline states | Required on every data view |
| Crash game visuals undefined | Layout, canvas layers, 4 visual states, bet button state table, performance rules |
| No native bridge | 12 wrapped Capacitor functions with web fallbacks |
| Only "language toggle" | English, Hindi, Telugu with Intl formatting |
| No accessibility or performance targets | Both added with numbers |
| Admin dashboard pages only listed | Layout, auth, per-page columns and actions, table standards |
| No page to download the APK or capture referral codes | apps/landing download page |
| No frontend tests | Unit, component, socket mocks, E2E, visual, performance, a11y |
Android (07_ANDROID_APK.md)
| Gap | Fix |
|---|---|
| CORS origin would be wrong (capacitor://localhost is iOS) | androidScheme: 'https' → https://localhost |
| Plugins used by the frontend not installed | Full plugin list |
| Referral lost for sideloaded installs | App Links + clipboard ref: fallback |
| Keyboard covering inputs, orientation, SDK levels | Defined |
Testing (08_TESTING.md)
Added mid-round join, clock skew, session revoke, password reset, leaderboard, partial admin aggregation, error-code coverage, seed script.
