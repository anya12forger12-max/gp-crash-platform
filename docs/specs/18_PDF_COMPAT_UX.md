# 18 — PDF-compatible additive UX

Part of the OpenCode build docs. Read `00_shared_contracts.md`,
`06_FRONTEND.md`, `05_SERVICE_LOGIC.md` and `17_OPERATOR_INTEGRATION.md` first.

The five Aviator PDFs describe player-facing affordances that the repo's
frontend spec did not mention. This spec adds only the **presentation** of
those affordances. Nothing here changes gameplay, wallet balances, auth,
session authority, realtime events, idempotency or money strings. Every item is
additive and removable without touching a game rule.

## 1. Reality-check reminder (responsible gaming)

- An opt-in, local-only reality-check card on the Play Responsibly screen.
  Default **off**; enabling is a player preference stored in local storage,
  never in the backend or wallet. There is no client countdown or elapsed-time
  claim: the client has no `sessionStartedAt` contract and must not invent one.
- Shows the already-loaded server-provided session limit (or a neutral fallback
  when unknown). It does not block a bet, cash-out, navigation or any essential
  action, and the server remains authoritative via `SESSION_LIMIT_REACHED`.
- Keyboard dismissible, `role="status"` (not `alert`), visible focus, and fully
  inert under reduced motion (no animation, no auto-dismiss timer race).
- No new endpoint: the existing responsible-gaming control state remains the
  source of truth for restrictions.

## 2. Demo/sandbox surface

- The existing landing demo panel is the **informational** surface: its copy
  now states explicitly that it is not a wallet or gameplay sandbox. It never
  creates a bet, credit, wallet event, round id or socket message. No new route
  or component is added.
- It reuses existing copy and tokens; no `/media`, `/videos`, `/audio`, fake
  balance, fake round history or fake payout is rendered.
- No new route is required if an in-place disclosure/dialog suffices; if a
  route is added it must be lazy and carry the same accessibility contract.

## 3. Cash-out shortcut

- A single keyboard shortcut on the crash screen that triggers the **existing**
  cash-out control when that control is enabled. It must call the same handler,
  idempotency key and socket event as the button; no second game action exists.
- Ignored while typing in an input, textarea, select or contenteditable, and
  when a modal/overlay owns focus. Must not trigger during a crashed or waiting
  round beyond what the button itself permits.
- Documented in the existing "How to play" guide; no new decorative control.

## 4. Chat moderation hooks

- There is no report/mute/block event or endpoint in the repo specs, so **no
  moderation control is added**. The only addition is a single "Contact
  support" link to the existing `/support` route, which does not claim
  enforcement and does not mutate chat state.
- Existing message rendering, `chat:send` flow, aria labels and crash feed
  tabids stay unchanged; no invented moderation payload is sent.

## 5. Sound cues (optional, default off)

- The crash screen mounts the existing prompt-4 `SoundToggle` and plays the
  existing synthesized `cashout` cue on a server-confirmed, bet-matched payout.
  No new audio file, cue engine, preference key or second switch is added; the
  upstream `gp.sound` preference and `playCue()` controller are reused.
- Default off; `playCue()` only creates an `AudioContext` after an opt-in and a
  user gesture, and silently absorbs blocked WebView autoplay. No per-tick or
  round-start sound is introduced (`06_FRONTEND.md` limits announcements to
  crash/cash-out results).
- Presentation only: a cue failure never blocks or delays gameplay.

## Testing and QA

- Unit tests for preference defaults, keyboard shortcut guards, reminder
  lifecycle, moderation endpoint gating and cue failure isolation.
- Existing crash/chat testids, aria labels, Redux dispatches and socket events
  must remain byte-identical.
- Run the 7-size responsive/a11y sweep (3840×2160 → 360×800), including reduced
  motion and keyboard-only navigation.
