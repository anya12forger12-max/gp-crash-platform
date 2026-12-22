# 14 — Aviator-Style Frontend Design (prompt 4)

This file maps the fourth reference PDF (`Aviator-Style Crash Game Frontend
Design Specification.pdf`, SHA-256 `b98eda7…`) onto the existing player app.
It is an **additive presentation layer** over `apps/web`; the canonical REST,
socket and money contracts in `00_shared_contracts.md` remain authoritative.

The PDF is an original design for a crash game *like* Aviator, not Spribe's
artwork, code or API. The platform stays fictional/play-money: no deposit,
withdrawal, real-money payment or operator funds are introduced here.

## Stack and structure

| Prompt choice | Repository equivalent |
|---|---|
| React + TypeScript + Vite | `apps/web` (React 18, strict TS, Vite) |
| Redux Toolkit | `src/app/store.ts` plus `src/realtime/feed-slice.ts`, `chat-slice.ts` |
| WebSocket with reconnect | `src/realtime/socket.ts`, mounted once by `RealtimeProvider` |
| PixiJS canvas | `src/features/crash/canvas.ts` |
| CSS variables + Tailwind | `packages/ui/src/tokens.css`, Tailwind utilities |
| i18n files | `src/i18n/locales/{en,hi,te}.ts` |
| Vitest | `test/prompt4-ui.test.tsx`, existing crash regression suites |

The PDF's suggested `web-client/` folder layout is not copied verbatim. The
monorepo already owns that separation (`app/`, `realtime/`, `features/`,
`packages/ui`, `i18n/`), and duplicating it would create two sources of truth.

The public landing page and authenticated player shell are one NeonVegas SPA.
They share `SiteBrand` and `SITE_NAVIGATION`; public links target landing
sections while player links target their matching application routes.

## Screen layout (§3)

`/crash` now uses one CSS grid:

- below 1024px: history → canvas → two bet panels → feed/chat;
- at 1024px and above: a 300–360px left feed column beside the game column.

The same components are used at both breakpoints; only grid placement changes.
Bet panels switch to two columns at 640px and stack on narrow phones. The
compact mobile order keeps the cash-out target in thumb reach.

## Design tokens and canvas (§4, §6)

`packages/ui/src/tokens.css` remains the single token authority. Its existing
dark/light/aviator palettes differ from the PDF's sample hex values by design;
the fixed multiplier bands are the same:

- `<2x`: `--mult-low` (blue)
- `2x–10x`: `--mult-mid` (purple)
- `≥10x`: `--mult-high` (pink)

`prompt4.ts` contains pure presentation helpers: phase mapping, band mapping,
a CSS-token-to-Pixi-colour reader, reduced-motion detection and the `C`
shortcut guard. `canvas.ts` resolves theme colours **once per theme change**
(not per frame), simplifies the gradient/glow under reduced motion, colours the
hero multiplier by band, reuses the floating cash-out label, and stops its
ticker while the tab is hidden. Every displayed multiplier and payout still
comes from the server; the client never computes a payout.

## Components (§5, §7–§11)

| Component | Implementation |
|---|---|
| AppShell / Header | existing `AppShell`, top bar and balance chip |
| HistoryStrip | `components/history-strip.tsx`; band-coloured chips, detail sheet, verify route |
| RoundStatus | `components/round-status.tsx`; one polite live region, phase badge, no per-tick announcements |
| GameCanvas | existing `CrashRenderer` with prompt-4 colour/reduced-motion work |
| BetPanel ×2 | `components/bet-panel.tsx`; independent amounts, auto cash-out, queued next-round intent |
| AutoBetSettings | the Auto tab inside `BetPanel`; auto cash-out target and one-tap queue/stop |
| BetsFeed / MyBets | `components/bets-feed.tsx`; tabs, bet count + staked header, capped scrolling list |
| TopWins | `components/top-wins.tsx`; day/month/year windows from server-confirmed wins |
| Chat | existing `ChatPanel`, a tab on mobile and a left-column panel on desktop |
| RulesModal / FairnessModal | `components/game-dialogs.tsx`; focus-trapping `Dialog` |
| Toasts | server result/error banners with `role="status"` / `role="alert"` |
| SoundToggle | `components/sound.ts` + `components/sound-toggle.tsx`; off by default, generated tones |

Both panels call the same acked `useBetting().placeBet` API with a fresh
idempotency key. The second panel uses suffixed test IDs (`place-bet-2`,
`cash-out-2`, …); panel one keeps the original IDs so the existing betting
regression suite still guards the money path.

## State, data flow and connection handling (§12)

`RealtimeProvider` remains the only owner of the socket. The crash screen must
not call `connectRealtime` (asserted by `test/realtime-lifecycle.test.ts`).
State stays in the existing slices: session/round, feed, chat, wallet balance.
While disconnected, both panels disable betting, `RoundStatus` shows
`RECONNECTING`, and an explicit offline banner appears. A payout is displayed
only after `bet:cashed_out` carries the wallet's paid amount.

## Interaction, sound and accessibility (§13–§15)

- `C` cashes out the active panel while flying, and is ignored inside inputs,
  textareas, selects and editable content.
- Bet, cash-out, crash and round-start cues are synthesised with Web Audio;
  no audio assets are shipped, and sound is off until the player opts in.
- Reduced motion is honoured in both Framer Motion chips and the Pixi renderer.
- Interactive controls are at least 44px, icon buttons have labels, dialogs
  trap focus and close on Escape, and money results use polite live regions.
- All visible crash strings live in the three locale files. `formatCurrency`
  uses `Intl.NumberFormat` for en-IN / hi-IN / te-IN.

## Fairness verification (§8, §11)

`verify.ts` already provided browser `SHA256`/`HMAC-SHA256`. Prompt 4 adds
`computeCrashPointBrowser()`, a BigInt-exact Web Crypto mirror of the server's
52-bit crash formula. A player can paste a revealed seed, client seed and nonce,
see whether the seed matches the published commitment, and see the recomputed
crash point. `fairness-verify.test.ts` cross-checks the browser verifier against
the server's own functions; `prompt4-ui.test.tsx` cross-checks the crash point.
Neither path can place a bet or move money.

## Deliberate deviations

The detailed rationale lives in `docs/DECISIONS.md`. In short:

- Canonical colon-separated socket events and the provider-owned connection are
  unchanged; no v1-only frame is emitted by the web client.
- Multi-round server-owned auto-bet sessions remain a v1 adapter feature. The
  Auto tab exposes auto cash-out and a one-tap queued bet, never a local
  payout decision.
- The live feed is capped at 200 rows (the store's existing bound) rather than
  adding a virtual-list dependency for a list that cannot currently grow past
  that cap.
- Operator embedding/postMessage theming is not built: §21 leaves standalone
  versus embedded open, and there is no operator origin allowlist to trust.
- Prompt 3's `reality_check` is opt-in on the v1 socket, so this canonical web
  surface surfaces responsible-gambling **refusals** instead of that frame.
- RTL is not applicable to English, Hindi or Telugu; date/number formatting is
  locale-aware through `Intl`.

## Tests

`test/prompt4-ui.test.tsx` covers phase mapping, multiplier bands, the `C`
shortcut guard, colour fallback, crash-point parity, sound opt-in, round
status, history detail, top wins, both dialogs, the second panel, the Auto tab
and feed rendering. Existing `crash-betting.test.tsx` and
`realtime-lifecycle.test.ts` guards remain green and unchanged in intent.
