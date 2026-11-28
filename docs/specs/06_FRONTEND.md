Frontend — Build Prompt
Part of the OpenCode build docs. Read 00_MASTER_INSTRUCTIONS.md first. This file is the complete prompt for all frontend work: the player app (runs inside the APK WebView), the crash game UI, the admin dashboard, and the APK download page.
You are a senior frontend engineer. Build a fast, polished, mobile-first UI that feels like a native app. Use endpoints from 02_API.md and events from 04_REALTIME_EVENTS.md. Do not add screens or features beyond this file.
Part 1 — Shared Frontend Setup
Tech
| Need | Library |
|---|---|
| Framework | React 18 + Vite + TypeScript (strict) |
| Styling | Tailwind CSS with CSS variables for design tokens |
| UI primitives | Radix UI (Dialog, Sheet/Drawer, Tabs, Switch, Toast, Dropdown) |
| State | Redux Toolkit + RTK Query |
| Routing | React Router v6 (lazy routes) |
| Forms | react-hook-form + zod (reuse schemas from packages/shared-types) |
| Realtime | socket.io-client (websocket transport only) |
| Game rendering | PixiJS v8 (imperative, not React-rendered) |
| Virtual lists | @tanstack/react-virtual |
| Tables (admin) | @tanstack/react-table |
| Charts (admin) | Recharts |
| i18n | i18next + react-i18next |
| QR | qrcode.react |
| Icons | lucide-react |
| Dates | dayjs |
| Toasts | sonner |
Shared UI Package
Create packages/ui used by apps/web, apps/admin, and the download page: tokens, Tailwind preset, and base components.
Design Tokens (CSS variables, dark default + light)
The shipped identity is the NEON EMPIRE brand system (Phase 53). The primitives
below are the only decorative colours; semantic tokens alias them in
`packages/ui/src/tokens.css`. See `docs/brand/01-TOKENS.md` for the full mapping.

| Brand primitive | Value | Role |
|---|---|---|
| --brand-void | #07090D | Deep Void / app background |
| --brand-obsidian | #0B1018 | Obsidian / primary surface |
| --brand-graphite | #10141C | Graphite / structural fill |
| --brand-elevated | #171D29 | Elevated Surface / nested cards |
| --brand-cyan | #00E5FF | Electric Cyan / live, links, focus |
| --brand-blue | #397BFF | Neon Blue / primary action |
| --brand-purple | #9B5CFF | Digital Purple / premium accents |
| --brand-pink | #FF2DAA | Cyber Pink / high-energy moments |
| --brand-gold | #D8B56A | Luxury Gold / VIP and rewards |
| --brand-text | #F3F6FC | Primary text |
| --brand-text-muted | #A5AFBF | Secondary text |

| Semantic token | Dark alias | Light treatment | Use |
|---|---|---|---|
| --bg | var(--brand-void) | #F3F6FC | App background |
| --surface | var(--brand-obsidian) | #FFFFFF | Cards, panels |
| --surface-2 | var(--brand-elevated) | #E8EDF5 | Inputs, nested cards |
| --border | graphite + muted mix | #D6DEE9 | Dividers |
| --text | var(--brand-text) | #10141C | Primary text |
| --text-muted | var(--brand-text-muted) | #4C586B | Secondary text |
| --primary | var(--brand-blue) | #2D5FD9 | Main CTA (Bet) |
| --success | #22C55E | #16A34A | Cash out, wins, positive |
| --warning | var(--brand-gold) | #8A6A2E | Pending, neutral caution |
| --danger | #FF4D6D | #C92A48 | Errors, crash |
| --info | var(--brand-cyan) | #007F96 | Links, info |
| --mult-low | var(--brand-cyan) | same | Crash point < 2x |
| --mult-mid | var(--brand-purple) | same | 2x–10x |
| --mult-high | var(--brand-pink) | same | ≥ 10x |

Typography: self-hosted Space Grotesk Variable for display/numerics and Inter
Variable for body; `ui-monospace` fallback for technical readouts. Numbers use
font-variant-numeric: tabular-nums so balances and multipliers don't jitter.
Scale: 12 / 14 / 16 / 20 / 24 / 32 / 40 / 56 (multiplier).
Spacing: 4px grid (4, 8, 12, 16, 24, 32).
Radius: 8 (inputs), 12 (cards), 999 (chips), 18/24 (large panels).
Motion: 150ms (press), 250ms (sheet/drawer), 600ms slow reveal; respect
prefers-reduced-motion. No rapid full-screen flashing.
Touch targets: minimum 44×44px.
Safe areas: env(safe-area-inset-*) on top bar, bottom bar and sheets.
Brand primitives: `BrandLogo`, `BrandFrame`, `BrandDivider`, `BrandBadge`,
`BrandStatus`, `BrandLoader` from `@gp/ui`; motif and focus CSS in
`@gp/ui/brand.css`.
Base Components (packages/ui)
Button (primary / success / warning / ghost / danger; sizes; loading state), IconButton, Input, AmountInput (decimal-safe, quick buttons ½ ×2 Min Max), Select, Switch, Tabs, Card, Badge, Chip, Avatar, Skeleton, EmptyState, ErrorState (with retry), Sheet (bottom sheet), Drawer (side), Dialog, ConfirmDialog, Toast, Spinner, CopyField (copy to clipboard with feedback), QRCode, ProgressBar, Stat, Table (admin), Pagination / InfiniteList, MaskedName, Money (formats with currency and 2–8 decimals), Multiplier (colored by range), TimeAgo, OfflineBanner.
Every Data View Must Have
Loading state (skeletons matching layout, no spinners over full page)
Empty state (icon + message + action if relevant)
Error state (message from error code + Retry)
Offline state (banner; queued actions disabled)
Pull-to-refresh on mobile lists
Error Handling
Map every API/WebSocket error code in 02_API.md to a translated, human message
401 → silent refresh once → on failure logout to Login
ACCOUNT_SUSPENDED / session:revoked → logout with message
Network failures → toast + retry option; never leave a button stuck loading
Part 2 — Player App (apps/web)
Folder Structure
src/
  app/            store.ts, router.tsx, providers.tsx
  api/            rtk base query (JWT + refresh), endpoints per service
  realtime/       socket client, middleware, clock sync
  native/         bridge.ts (Capacitor wrappers with web fallbacks)
  features/
    auth/ lobby/ crash/ wallet/ history/ fairness/ vip/ referral/ profile/ settings/ leaderboard/
  components/     app-shell, top-bar, side-drawer, bottom-nav
  i18n/           en.json, hi.json, te.json
  styles/
State (Redux Toolkit)
| Slice | Holds |
|---|---|
| auth | tokens (in memory + Capacitor Preferences), user, status |
| settings | language, theme |
| wallet | balance (updated from wallet:update) |
| crash | round status, roundId, seedHash, startedAt, multiplier, crashPoint, recent rounds, myBets, clock offset |
| feed | allBets, liveWins (max 200 each) |
| chat | messages (max 100) |
| connection | socket status, network status |
RTK Query for all REST calls with tags for cache invalidation (e.g. deposit confirmed → invalidate Payments, Balance).
Realtime Client
Connect after login with transports: ['websocket'], auth token in query
Reconnect with exponential backoff (0.5s → 10s max), refresh token before reconnect if expired
On connect: handle round:snapshot, feed:snapshot, chat:snapshot
Clock sync: time:ping every 30s, keep median offset of last 5
Socket middleware dispatches events to slices; bet actions use acks with 5s timeout
On server:reconnect reconnect immediately; on session:revoked logout
App Shell
Top bar (56px): menu button (opens side drawer), logo, balance chip (tap → Wallet), "Deposit" button
Side drawer (persistent account menu): avatar + username + VIP badge + progress; links: Profile, Wallet & Transactions, Bet History, Provably Fair, VIP Club, Refer & Earn, Leaderboard, Settings (language, theme), Logout
Bottom nav (64px + safe area): Home, Crash, Wallet, History, Menu
Hardware back button: close sheet/drawer first → go back → on Home show "Press again to exit"
Offline banner under top bar when network is lost
Routes
| Path | Screen | Auth |
|---|---|---|
| /splash | Splash + OTA check | no |
| /login | Login | no |
| /register | Register | no |
| /forgot | Forgot / reset password | no |
| / | Home / Lobby | yes |
| /crash | Crash game | yes |
| /wallet | Wallet (Deposit / Withdraw / Transactions tabs) | yes |
| /wallet/deposit/crypto | Crypto deposit | yes |
| /wallet/deposit/fiat | Fiat deposit | yes |
| /wallet/withdraw | Withdraw | yes |
| /payments/:id | Payment status | yes |
| /history | Bet history | yes |
| /history/:betId | Bet detail | yes |
| /fairness | Provably fair | yes |
| /fairness/verify/:roundId? | Verifier | yes |
| /vip | VIP club | yes |
| /referral | Refer & earn | yes |
| /leaderboard | Leaderboard | yes |
| /profile | Profile | yes |
| /settings | Settings + sessions + change password | yes |
| /personalization | Transparent preferences and discovery suggestions | yes |
All routes lazy-loaded except shell, login and crash.
Screens
Splash
Logo on --bg, progress bar
Calls native OTA check; mandatory update → "Updating…" with progress; then checks stored token → Home or Login
Max 3s unless an update is downloading
Login / Register / Forgot
Login: login (email/phone/username), password with show/hide, submit, links to Register and Forgot
Register: username (3–20, live availability check on blur), email or phone, password (strength meter), confirm, referral code (prefilled from deep link or clipboard ref: value, editable), submit
Forgot: step 1 login → step 2 OTP (6 boxes, auto-advance, resend timer 60s) + new password
Inline validation with zod messages; submit disabled while invalid or loading; device ID sent automatically
Home / Lobby
Balance card with Deposit / Withdraw buttons
Games grid from GET /v1/games (card: artwork, name, "Live" badge with online count)
Live Wins horizontal ticker (latest 20 from feed)
VIP progress mini-card (tier, % to next)
Leaderboard preview (top 5 today)
Top wins preview (Aviator parity): Day / Month / Year chips over `GET /v1/leaderboard/top-wins`; rows show masked name, multiplier, payout and timestamp from the settled server result. This is a feed of single wins, not the aggregated leaderboard.
Wallet & Transactions
Header balance card
Tabs: Deposit | Withdraw | Transactions
Deposit: method picker (Crypto / Fiat)
- **Crypto:** coin select → network select → address in CopyField + QR code + network warning ("Send only \<coin> on \<network>") + minimum deposit + live status "Waiting for deposit… n/N confirmations"
Fiat: amount input with presets, provider select, "Continue" opens provider page in the in-app browser (Capacitor Browser); on return, poll GET /v1/payments/:id and show status
Withdraw: method, amount (shows available balance, min/max, Max button), destination form (crypto address with network, or fiat details per provider), ConfirmDialog with summary, then status screen ("Pending approval" if above threshold)
Transactions: virtualized list from GET /v1/wallet/transactions; filter chips (All, Deposits, Withdrawals, Bets, Payouts, Rakeback, Commission); row: icon, type, amount (+green / −default), balance after, time; tap payment rows → /payments/:id
Payment Status
Timeline: Created → Confirming (n/N) → Confirmed / Awaiting approval → Completed / Rejected
Amount, method, tx hash (copy, link to explorer), provider ref, timestamps
Auto-refresh every 5s while not final
Bet History
Virtualized list, infinite scroll (cursor)
Filters: game, status (Won / Lost / Cancelled), date range sheet
Row: time, game icon, amount, multiplier (colored), payout (+green or 0), status badge
Summary bar: total wagered, total won, net (for loaded range)
Detail: all fields + round ID, seed hash, client seed, nonce, "Verify this round" button → verifier prefilled
Provably Fair
Card "Current seeds": server seed hash (copy), client seed (editable, randomize button), nonce
"Change client seed" and "Rotate server seed" (ConfirmDialog; shows revealed previous seed after)
Verifier: inputs server seed, client seed, nonce (or round ID auto-fetch) → computes HMAC-SHA256 in-browser with Web Crypto using the exact formula from 05_SERVICE_LOGIC.md (shared function in packages/shared-types) → shows hash, derived number, result, and ✓ match / ✗ mismatch against server result
Short "How it works" explainer with the formula
VIP Club
Current tier card: badge, name, total wagered, progress bar to next tier with remaining amount
Rakeback accrued with "Claim" button (disabled at 0; success toast + balance animation)
Loyalty coins balance
Tiers table: name, required wager, rakeback %, coin rate; current tier highlighted
Refer & Earn
Referral code (CopyField), share link (native Share sheet), QR of link
Stats: referred users per level, total commission, pending commission
Commission list (virtualized): referred user (masked), bet amount, commission, level, date
"How it works" with per-level percentages from config
Leaderboard
Tabs Daily / Weekly; rank, masked name, total payout, best multiplier; current user highlighted if in top 50
Profile & Settings
Profile: avatar, username (editable), email/phone (read-only), member since, VIP tier
Settings: language (English, हिन्दी, తెలుగు), theme (Dark / Light / System), change password, active sessions list with "Log out all devices", app version + bundle version
Settings also exposes the player-owned discovery choices: explicit game categories, a suggestions on/off switch, and a confirmed reset. Every control says whether its value is local-only or persisted by `/v1/personalization/preferences`; an unreachable backend is reported, never replaced with invented values.
Logout with ConfirmDialog

### Personalization (/personalization)

Purpose: make discovery explainable and user-controlled, not "AI".

- The screen must state its storage boundary explicitly. A local preview says "Local only — not synced"; a screen backed by the personalization service says so only after a successful `GET /v1/personalization/preferences`. Failures show an error with retry, never sample preferences.
- Suggestions come only from the live game catalogue, the player's own recorded bets, and choices the player made here or in Settings. Every suggestion carries a short reason ("Matches the Table category you selected", "Same category as a game you starred"). No win, payout, luck or "gaming intensity" claim is allowed.
- Controls: recommendations on/off, explicit category interests, dashboard widget visibility/order, reset local choices, and erase backend personalization data with confirmation. Turning suggestions off never hides the full catalogue.
- Events are allowlisted and minimal: page/game views, favourite changes, dashboard changes, `search` with a result count only (never the search text), preference updates, and feature engagement. No password, auth code, recovery code, payment credential, bet amount/outcome, device fingerprint or sensitive attribute is collected here.
- Loading, empty, error and offline states are required. Keyboard labels, 44px touch targets, reduced motion and both themes apply as elsewhere.

Part 3 — Crash Game Screen (/crash)
Layout (portrait, top → bottom)
| Section | Height | Contents |
|---|---|---|
| Recent rounds bar | 36px | Horizontal chips of last 20 crash points, colored by range; tap → round detail sheet with verify link |
| Game canvas | ~42% of viewport (min 220px) | PixiJS stage |
| Bet panel | auto | Amount, auto-cashout, main button |
| Tabs panel | remaining, scrollable | All Bets · Live Wins · My Bets · Chat |
Canvas (PixiJS v8)
Layers (bottom → top): background gradient + subtle grid → axis labels (x: seconds, y: multiplier, auto-scaling) → filled area under the curve → curve line (4px, --primary, glow) → plane sprite at the curve tip, rotated to the curve tangent → center multiplier text → state overlays
WAITING: "Next round in 4.2s" + horizontal countdown bar draining to 0; plane parked bottom-left; seed hash shown small with copy
RUNNING: multiplier text counts up in --text, turns --success once the user has an active bet above their stake; axes rescale smoothly; plane follows the tip
CRASHED: curve and text turn --danger, text shows "Flew away! 2.47x", plane flies off-screen with a quick burst, freeze for 2s, then fade to WAITING
Cashed out: floating "+₹payout @ 1.85x" label rises from the curve at the cash-out point
Rendering rules:
The client only mirrors the server. Compute the displayed value as m(serverNow - startedAt) with the shared formula and the clock offset; snap to each round:tick; never show a value above crashPoint after round:crash
Pixi Application with resolution = min(devicePixelRatio, 2), antialias: true
Reuse Graphics and Text objects (no per-frame allocations)
Pause the ticker when the tab is hidden or the app is backgrounded; resync from round:snapshot on resume
Resize with a ResizeObserver
Asset pack (plane sprite, burst particles) under 300 KB, preloaded on the splash screen
Bet Panel
AmountInput with − / + steppers, quick buttons (½, ×2, Min, Max) and preset chips; validated against min_bet, max_bet and balance
Auto cash-out Switch + multiplier input (min 1.01, 2 decimals)
Main button, full width, 56px tall; states:
| Round state | User bet | Button | Color |
|---|---|---|---|
| WAITING | none | "Bet ₹amount" | primary |
| WAITING | placed | "Cancel" | warning |
| RUNNING | none | "Waiting for next round" (disabled), or "Bet next round" (queues) | muted / primary |
| RUNNING | active | "Cash out ₹live-payout" (updates every frame) | success |
| any | request pending | spinner, disabled | — |
Optimistic UI is not allowed for money: show the result only after the ack arrives
Haptic feedback on bet accepted and cash out (Capacitor Haptics)
Keep the last amount and auto cash-out value in local preferences
Second stake (Aviator parity): an opt-in "Add second stake" switch reveals an independent panel with its own AmountInput ("Second wager"), auto cash-out, queue/cancel and cash-out controls. Both stakes are placed with fresh idempotency keys in the same round; each acked `betId` drives its own panel. The primary panel's labels, text and test ids stay unchanged.
Auto Play (Aviator parity): 10/20/50/100 rounds with at least one stop condition (cash decrease, cash increase, single win). Thresholds are validated as canonical 8dp money strings; the run places the primary stake once per waiting round, compares the authoritative balance to a start-of-run snapshot with decimal.js, and stops on a threshold, refusal, disconnect or manual stop.
The crash HUD carries a `? Rules` button opening an in-game tutorial/rules dialog. It explains two stakes, auto cash-out, Auto Play, recent crash points and provably fair verification without promising a payout.
Tabs Panel
All Bets: header with the count of players and the total staked this round; virtualized rows: masked name, bet, multiplier (when cashed out), payout; the current user's row is highlighted and pinned on top; max 200 rows
Live Wins: virtualized rows: masked name, game, multiplier chip, payout; new rows animate in from the top
My Bets: the user's last 20 bets from History, with verify links
Chat: messages list (virtualized, auto-scroll unless the user scrolled up, "New messages" pill), input with a 200-character counter, send disabled while rate limited (countdown shown), username colored by VIP tier
Performance Targets
60 FPS on a mid-range Android device (e.g. 4 GB RAM, Snapdragon 6xx)
Ticker and chat updates batched every 300ms and must not drop frames on the canvas
Memory stable across 100 rounds (no leaks: sockets, Pixi objects, listeners)
Part 4 — Native Bridge, i18n, Accessibility, Performance
Native Bridge (src/native/bridge.ts)
Wrap every Capacitor call with a web fallback so the SPA also runs in a normal browser for development.
| Function | Plugin | Web fallback |
|---|---|---|
| getDeviceId() | @capacitor/device | random ID kept in localStorage |
| storage.get/set | @capacitor/preferences | localStorage |
| share(text, url) | @capacitor/share | navigator.share or copy |
| copy(text) | @capacitor/clipboard | navigator.clipboard |
| openExternal(url) | @capacitor/browser | window.open |
| onAppState(cb) | @capacitor/app | visibilitychange |
| onBackButton(cb) | @capacitor/app | none |
| onNetwork(cb) | @capacitor/network | online/offline events |
| haptic(type) | @capacitor/haptics | no-op |
| ota.check/notifyReady | @capgo/capacitor-updater | no-op |
| statusBar(theme) | @capacitor/status-bar | no-op |
| onDeepLink(cb) | @capacitor/app appUrlOpen | read ?ref= from URL |
i18n
Languages: English (default), Hindi, Telugu; every visible string goes through t(); no hard-coded text
Numbers and money through Intl.NumberFormat, dates through dayjs with the locale
Language change applies instantly and is saved
Accessibility
All interactive elements have labels; icon buttons have aria-label
Text contrast of at least 4.5:1 in both themes
Focus-visible styles; dialogs trap focus
Multiplier changes are not announced every frame (only crash and cash-out results via aria-live="polite")
Performance Budgets
Initial JS under 250 KB gzipped (excluding lazy routes and Pixi); crash route chunk under 350 KB gzipped
Time to interactive under 2.5s on the mid-range device from local assets
Images in WebP/AVIF; fonts self-hosted, subset, font-display: swap
Lists virtualized when they can exceed 50 rows
Memoize selectors (reselect); components subscribe only to what they render (the multiplier text must not re-render the whole screen)
Environment
VITE_API_URL, VITE_WS_URL, VITE_CDN_URL, VITE_APP_VERSION
Build output in apps/web/dist, copied to the Capacitor Android assets
Part 5 — Admin Dashboard (apps/admin)
Layout
Desktop first (min 1280px), usable on a tablet
Left sidebar (collapsible) with items filtered by role; top bar with environment badge (STAGING / PRODUCTION in red), admin email, role, logout
Same tokens as the player app (dark default)
Auth
Login: email, password, then a 6-digit TOTP step
Session expires after 30 min idle, with a warning dialog at 28 min
Hide menu items and routes the role cannot access; a direct URL to them shows 403
Pages
| Page | Role | Contents |
|---|---|---|
| Overview | all | Stat cards (online users, live bets, staked this round, deposits today, withdrawals today, pending withdrawals, open risk flags); line charts for bets per minute and deposits vs withdrawals over 24h; live via /admin socket stats:update |
| Live Exposure | risk, superadmin | Current round ID, status, live multiplier; big numbers for liability now and max liability; live table of active bets (user, amount, auto cash-out, potential payout) sortable by payout; history chart of liability during the round; updates via exposure:update |
| Withdrawals | finance | Tabs Pending / Approved / Rejected; columns: time, user, method, amount, destination (copy), user's risk flags count, VIP tier; row → drawer with the user summary; Approve / Reject (reason required) with ConfirmDialog; new items highlighted via withdrawal:pending |
| Risk Flags | risk | Filters by type, status and date; columns: time, user, type, details summary; drawer showing related accounts (same device/IP) with links; Mark reviewed / Dismiss with a note |
| Users | support+ | Search by username, email, phone, user ID, device ID; detail page tabs: Overview (profile, status, VIP, balance), Devices & sessions, Bets, Transactions, Payments, Risk flags; actions by role: Suspend / Activate, Force logout |
| Config | superadmin | Grouped form (Game, Bets, Payments, Withdrawals, VIP, Referral, Risk) with zod validation, a diff preview before saving, and a ConfirmDialog; shows who last changed each key and when |
| OTA Bundles | superadmin | Table: version, min native version, mandatory, active, created; upload zip (drag and drop, progress); Activate / Deactivate with confirm |
| Audit Log | superadmin | Filter by admin, action and date; JSON details viewer |
| Personalization Analytics | superadmin | Aggregate opt-in counts and allowlisted event counts from `GET /v1/admin/personalization/analytics`; labelled "live backend data". No user-level rows, no inferred traits, no sample data |
Table Standards
Server-side pagination, sorting and filters kept in the URL query string
Column visibility toggle, CSV export of the current page
Loading skeleton rows, empty state and error state with retry
Money right-aligned in tabular numbers; timestamps in local time with a UTC tooltip
Part 6 — APK Download Page (apps/landing)
A static page served at https://app.<domain>/ (and /r/<code> for referral links).
Hero with app name, screenshots carousel and a large "Download APK" button (version, file size)
SHA-256 checksum with copy button
Step-by-step install guide with images: download → allow install from this source → open → install
- Referral capture: when opened via `/r/<code>` or `?ref=<code>`, show "Invited by code XXXX", copy `ref:XXXX` to the clipboard on the download tap, and show an "Open app" button with the deep link `https://app.<domain>/r/<code>` for users who already installed it
Reads the latest APK info from GET /v1/app/version (or a static latest.json written by CI)
Lighthouse score of at least 90 for performance and accessibility on mobile
Part 7 — Frontend Testing
| Type | Tool | Coverage |
|---|---|---|
| Unit | Vitest | formatters, AmountInput math, multiplier formula, provably fair verifier (known vectors), error-code mapping |
| Component | Testing Library | every base component; bet button state machine (all rows of the table); forms validation |
| Socket mocks | mock socket.io server | snapshot on join mid-round, reconnect, session revoked, ack timeout |
| E2E | Playwright (Pixel 7 + iPhone 13 viewports, dark and light) | register with referral → deposit (mock) → bet → cash out → history → verify → VIP claim → referral stats → withdraw → admin approves |
| Visual regression | Playwright screenshots | every screen in both themes and all 3 languages |
| Performance | Chrome DevTools trace in CI (headless) | crash screen for 60s holds ≥ 55 FPS average; no memory growth over 50 rounds |
| Accessibility | axe-core in Playwright | no serious or critical violations |
Frontend Definition of Done
Every route in the table exists with loading, empty, error and offline states
Every endpoint in 02_API.md that belongs to the player or admin is used by a screen
Every WebSocket event in 04_REALTIME_EVENTS.md is handled
Both themes and all 3 languages complete, no missing keys (CI check)
Crash game meets the performance targets on a real mid-range device
All frontend tests pass
FILE: 07_ANDROID_APK.md
Android APK
Part of the OpenCode build docs. Read 00_MASTER_INSTRUCTIONS.md first. Native wrapper, OTA hot updates, and signed release build.
Native Wrapper (apps/mobile)
Uses the OTA endpoint in 02_API.md. Build apps/mobile.
Init Capacitor 6 with Android platform; appId and appName from env (APP_ID, APP_NAME).
Load the SPA bundle from local assets (built output of apps/web), full-screen, no browser UI, hardware back button handled by SPA router.
AndroidManifest permissions: INTERNET, ACCESS_NETWORK_STATE, storage for asset cache. Device ID via @capacitor/device getId() passed to SPA through a JS bridge.
Network plugin: show offline screen and reconnect sockets on network change.
Splash screen and adaptive app icon (placeholders in apps/mobile/resources, generated with @capacitor/assets).
Deep links: https://<domain>/r/<code> and custom scheme open the app with referral code param.
Status bar and navigation bar colors match theme.
WebView settings: hardware acceleration on, mixed content off, cleartext traffic off (HTTPS only; allow http only in debug build for local testing).
Verify: pnpm --filter @gp/web build && npx cap sync android && cd android && ./gradlew assembleDebug produces an APK that installs on an emulator and logs in against local backend (use 10.0.2.2).
OTA Hot-Code Updates
Uses the OTA endpoint in 02_API.md and OTA logic in 05_SERVICE_LOGIC.md.
Current status: the splash screen only checks the version and blocks unverifiable
or incompatible answers; it does not download, verify or apply a bundle. The
steps below are the intended client path, not shipped behaviour.
Use @capgo/capacitor-updater in manual (self-hosted) mode, or a custom plugin if preferred.
On app start and on resume: call GET /v1/app/version with current bundle + native version.
If update available: download zip, verify SHA-256 checksum against response, set as next bundle.
mandatory = apply immediately with a short loading screen
optional = apply on next launch
Call notifyAppReady() after the SPA boots; auto-rollback to previous bundle if not called within 10s.
Add script pnpm ota:publish that builds apps/web, zips dist, computes SHA-256, uploads to object storage, and registers it via the OTA internal endpoint.
Verify: publish version 1.0.1 locally, reopen app, confirm it switches bundles and rollback works with a deliberately broken bundle.
Signed Release Build
Set production API and WebSocket URLs via apps/web/.env.production; rebuild web and npx cap sync android.
Versioning: versionCode and versionName in android/app/build.gradle read from env/CI.
Generate a release keystore with keytool (document the command; never commit the keystore). Configure signingConfigs.release reading from keystore.properties (gitignored).
Enable R8/minify and resource shrinking; add ProGuard rules needed by Capacitor plugins.
Build: ./gradlew assembleRelease (APK) and ./gradlew bundleRelease (AAB).
Verify signature with apksigner verify --print-certs.
Test the release APK on a physical device: login, deposit flow (sandbox provider), full round, cashout, OTA update, deep link referral.
Add a GitHub Actions workflow that builds and signs the release using keystore from CI secrets and uploads the APK as an artifact.
Write docs/RELEASE.md with the full release checklist.
Additions (required for a complete working app)
Capacitor Config (capacitor.config.ts)
server.androidScheme: 'https' (origin https://localhost; must be in the API CORS_ORIGIN)
android.allowMixedContent: false; webContentsDebuggingEnabled only in debug builds
plugins.Keyboard.resize: 'body' so inputs are not hidden by the keyboard
plugins.SplashScreen.launchAutoHide: false (the SPA hides it after boot)
Required Plugins
@capacitor/app, @capacitor/device, @capacitor/preferences, @capacitor/network, @capacitor/share, @capacitor/clipboard, @capacitor/browser, @capacitor/haptics, @capacitor/status-bar, @capacitor/splash-screen, @capacitor/keyboard, @capgo/capacitor-updater
Deep Links & Referral
Android App Links for https://app.<domain>/r/* with assetlinks.json hosted on the landing domain (SHA-256 of the release signing cert)
- Custom scheme fallback `<appscheme>://r/<code>`
On first launch, if no deep link, read the clipboard once for ref:<code> and prefill Register
Android Details
minSdkVersion 24, targetSdkVersion = latest stable
Portrait orientation lock
Immersive-friendly: edge-to-edge with safe-area insets handled by the SPA
Network security config: cleartext only for 10.0.2.2 in the debug build
App icon (adaptive) + splash for all densities via @capacitor/assets
Handle onPause/onResume → the SPA pauses the canvas and resyncs
