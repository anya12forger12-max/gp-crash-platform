import { create } from "zustand";
import { translate, isLocale, type Locale } from "./i18n";
import { sounds } from "./sound";
import type {
  AviatorState,
  BetPanel,
  FeedItem,
  NotificationItem,
  ServerFrame,
  TickFrame,
  OkFrame,
} from "./protocol";

/* ========================================================================
   Global game store (Zustand).
   Slices: connection, round, bets, feed, history, wallet, chat, settings,
   toasts, request tracking, terms acceptance.
   ======================================================================== */

export interface MyBet {
  betId: string;
  panel: BetPanel;
  amount: string;
  autoCashout?: string | null;
  status: string;
  cashedMult?: string | null;
  payout?: string;
}

export interface PendingRequest {
  kind: "bet" | "cashout" | "cancel_bet" | "auto_start" | "auto_stop";
  panel: BetPanel;
  amount?: string;
  autoCashout?: string | null;
  betId?: string;
}

export interface Toast {
  id: number;
  kind: "win" | "error" | "info";
  text: string;
}

export interface Limits {
  minBet: string;
  maxBet: string;
  maxWin: string;
  houseEdge: string;
  crashMax: number;
  bettingWindowMs: number;
}

export interface GameStore {
  // connection
  connected: boolean;
  serverOffsetMs: number; // serverTime - clientTime
  // identity of the active session (set on connect)
  playerId: string;
  operatorId: string;

  // round
  roundId: string;
  state: AviatorState;
  seedHash: string;
  nextSeedHash: string;
  bettingEndsAt: number;
  flightStart: number;
  crashMult: string | null;
  lastTick: TickFrame | null;
  revealedSeed: string | null;
  clientSeed: string;
  nonce: number;

  // wallet
  balance: string;
  currency: string;
  limits: Limits;

  // bets
  myBets: MyBet[];
  autoSessions: Record<BetPanel, boolean>;
  pending: Record<string, PendingRequest>;
  panelErrors: Record<BetPanel, string | null>;

  // feed
  feed: FeedItem[];
  betCount: number;
  totalStaked: string;

  // history
  history: string[];

  // chat
  chat: Array<{ id: string; user: string; text: string; time: number }>;

  // toasts
  toasts: Toast[];

  // notifications
  notifications: NotificationItem[];
  notificationsUnread: number;
  markNotificationsRead: () => void;
  setIdentity: (identity: { playerId: string; operatorId: string }) => void;

  // presentation prefs
  language: Locale;
  setLanguage: (language: Locale) => void;

  // actions
  handleFrame: (frame: ServerFrame) => void;
  setConnected: (connected: boolean) => void;
  pushToast: (kind: Toast["kind"], text: string) => void;
  dismissToast: (id: number) => void;
  beginRequest: (reqId: string, request: PendingRequest) => void;
  cancelPending: (reqId: string) => void;
  clearPanelError: (panel: BetPanel) => void;
  serverNow: () => number;

  // === Terms acceptance ===
  hasAcceptedTerms: boolean;
  hasAcceptedPrivacy: boolean;
  hasAcceptedAge: boolean;
  setAcceptTerms: (value: boolean) => void;
  setAcceptPrivacy: (value: boolean) => void;
  setAcceptAge: (value: boolean) => void;
  acceptTerms: (value: boolean) => void;
  acceptPrivacy: (value: boolean) => void;
  acceptAge: (value: boolean) => void;
}

const DEFAULT_LIMITS: Limits = {
  minBet: "1.00",
  maxBet: "5000.00",
  maxWin: "10000.00",
  houseEdge: "0.01",
  crashMax: 10000,
  bettingWindowMs: 5000,
};

interface GameStoreSlice {
  hasAcceptedTerms: boolean;
  hasAcceptedPrivacy: boolean;
  hasAcceptedAge: boolean;
}

function readTermsState(): GameStoreSlice {
  try {
    return {
      hasAcceptedTerms: localStorage.getItem("aviator_terms") !== null,
      hasAcceptedPrivacy: localStorage.getItem("aviator_privacy") !== null,
      hasAcceptedAge: localStorage.getItem("aviator_age") !== null,
    };
  } catch {
    return { hasAcceptedTerms: false, hasAcceptedPrivacy: false, hasAcceptedAge: false };
  }
}

const DEFAULT_TERMS: GameStoreSlice = readTermsState();

const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
let toastSeq = 0;

function clearPendingTimer(reqId?: string): void {
  if (!reqId) return;
  const timer = pendingTimers.get(reqId);
  if (timer) clearTimeout(timer);
  pendingTimers.delete(reqId);
}

export const useGameStore = create<GameStore>((set, get) => ({
  // connection
  connected: false,
  serverOffsetMs: 0,
  playerId: "",
  operatorId: "",

  roundId: "",
  state: "WAITING",
  seedHash: "",
  nextSeedHash: "",
  bettingEndsAt: 0,
  flightStart: 0,
  crashMult: null,
  lastTick: null,
  revealedSeed: null,
  clientSeed: "",
  nonce: 0,

  balance: "0.00",
  currency: "INR",
  limits: DEFAULT_LIMITS,

  myBets: [],
  autoSessions: { 1: false, 2: false },
  pending: {},
  panelErrors: { 1: null, 2: null },

  feed: [],
  betCount: 0,
  totalStaked: "0.00",

  history: [],
  chat: [],
  toasts: [],

  // notifications
  notifications: [],
  notificationsUnread: 0,
  markNotificationsRead: () =>
    set((st) => ({
      notificationsUnread: 0,
      notifications: st.notifications.map((n) => ({ ...n, read: true })),
    })),
  setIdentity: ({ playerId, operatorId }) => set({ playerId, operatorId }),

  language: (() => {
    try {
      const stored = localStorage.getItem("aviator.language");
      return isLocale(stored) ? stored : "en";
    } catch {
      return "en" as Locale;
    }
  })(),
  setLanguage: (language) => {
    try {
      localStorage.setItem("aviator.language", language);
    } catch {
      /* private mode */
    }
    set({ language });
  },

  // === Terms acceptance ===
  hasAcceptedTerms: DEFAULT_TERMS.hasAcceptedTerms,
  hasAcceptedPrivacy: DEFAULT_TERMS.hasAcceptedPrivacy,
  hasAcceptedAge: DEFAULT_TERMS.hasAcceptedAge,
  setAcceptTerms: (value: boolean) => set({ hasAcceptedTerms: value }),
  setAcceptPrivacy: (value: boolean) => set({ hasAcceptedPrivacy: value }),
  setAcceptAge: (value: boolean) => set({ hasAcceptedAge: value }),
  acceptTerms: (value: boolean) => set({ hasAcceptedTerms: value }),
  acceptPrivacy: (value: boolean) => set({ hasAcceptedPrivacy: value }),
  acceptAge: (value: boolean) => set({ hasAcceptedAge: value }),

  // === Existing actions ===
  handleFrame: (frame) => {
    const s = get();
    switch (frame.t) {
      case "snapshot": {
        const offset = frame.serverTime - Date.now();
        const limits: Limits = {
          minBet: frame.limits.minBet,
          maxBet: frame.limits.maxBet,
          maxWin: frame.limits.maxWin,
          houseEdge: frame.limits.houseEdge ?? DEFAULT_LIMITS.houseEdge,
          crashMax: frame.limits.crashMax ?? DEFAULT_LIMITS.crashMax,
          bettingWindowMs: frame.limits.bettingWindowMs ?? s.limits.bettingWindowMs,
        };
        set({
          serverOffsetMs: offset,
          playerId: frame.playerId ?? s.playerId,
          operatorId: frame.operatorId ?? s.operatorId,
          roundId: frame.round.id,
          state: frame.round.state,
          seedHash: frame.round.seedHash,
          nextSeedHash: frame.round.nextSeedHash ?? "",
          bettingEndsAt: frame.round.bettingEndsAt,
          flightStart: frame.round.flightStart,
          clientSeed: frame.round.clientSeed ?? "",
          nonce: frame.round.nonce ?? 0,
          balance: frame.balance.amount,
          currency: frame.balance.currency,
          myBets: frame.myBets.map((b) => ({
            betId: b.betId,
            panel: b.panel,
            amount: b.amount,
            autoCashout: b.autoCashout ?? null,
            status: b.status,
            cashedMult: b.cashedMult ?? null,
            payout: b.payout,
          })),
          history: (frame.history ?? []).slice(0, 20),
          limits,
          crashMult: frame.round.crashMult ?? null,
          lastTick: null,
          revealedSeed: frame.round.revealedSeed ?? null,
          chat: frame.chat ? frame.chat.slice(-100) : [],
          notifications: frame.notifications ?? [],
          notificationsUnread: frame.unreadNotifications ?? 0,
          autoSessions: { 1: false, 2: false },
          pending: {},
          panelErrors: { 1: null, 2: null },
        });
        break;
      }
      case "round_start":
        sounds.start();
        set((st) => ({
          roundId: frame.roundId,
          state: frame.state ?? "BETTING",
          seedHash: frame.seedHash,
          nextSeedHash: frame.nextSeedHash ?? "",
          bettingEndsAt: frame.bettingEndsAt,
          limits: frame.bettingWindowMs ? { ...st.limits, bettingWindowMs: frame.bettingWindowMs } : st.limits,
          flightStart: 0,
          clientSeed: frame.clientSeed ?? st.clientSeed,
          nonce: frame.nonce ?? st.nonce,
          crashMult: null,
          lastTick: null,
          revealedSeed: null,
          myBets: [],
          feed: [],
          betCount: 0,
          totalStaked: "0.00",
          panelErrors: { 1: null, 2: null },
        }));
        break;
      case "betting_closed":
        set({ state: "FLYING", flightStart: frame.flightStart });
        break;
      case "tick":
        set((st) => ({
          lastTick: frame,
          state: st.state === "BETTING" || st.state === "WAITING" ? "FLYING" : st.state,
        }));
        break;
      case "crash": {
        sounds.crash();
        const crashedRoundId = frame.roundId;
        set((st) => ({
          state: "CRASHED",
          crashMult: frame.mult,
          revealedSeed: frame.seed ?? st.revealedSeed,
          clientSeed: frame.clientSeed ?? st.clientSeed,
          nonce: frame.nonce ?? st.nonce,
          history:
            st.history[0] === frame.mult
              ? st.history
              : [frame.mult, ...st.history].slice(0, 20),
        }));
        setTimeout(() => {
          const st = get();
          if (st.state === "CRASHED" && st.roundId === crashedRoundId) {
            set({ state: "WAITING" });
          }
        }, 2500);
        break;
      }
      case "bet_ok": {
        sounds.bet();
        if (frame.reqId) clearPendingTimer(frame.reqId);
        set((st) => ({
          balance: frame.balance ?? st.balance,
          pending: frame.reqId ? omitKey(st.pending, frame.reqId) : st.pending,
          panelErrors: { ...st.panelErrors, [frame.panel]: null },
          myBets: [
            ...st.myBets.filter((b) => b.panel !== frame.panel),
            { betId: frame.betId, panel: frame.panel, amount: frame.amount, status: "placed" },
          ],
        }));
        break;
      }
      case "bet_err": {
        if (frame.reqId) clearPendingTimer(frame.reqId);
        const info = s.pending[frame.reqId];
        const message = frame.message || frame.code;
        get().pushToast("error", message);
        set((st) => ({
          pending: frame.reqId ? omitKey(st.pending, frame.reqId) : st.pending,
          panelErrors: info
            ? { ...st.panelErrors, [info.panel]: message }
            : st.panelErrors,
        }));
        break;
      }
      case "cashout_ok": {
        sounds.cashout();
        if (frame.reqId) if (frame.reqId) clearPendingTimer(frame.reqId);
        const info = frame.reqId ? s.pending[frame.reqId] : undefined;
        set((st) => {
          const existing = st.myBets.find((b) => b.betId === frame.betId);
          let myBets: MyBet[];
          if (existing) {
            myBets = st.myBets.map((b) =>
              b.betId === frame.betId
                ? { ...b, status: "won", cashedMult: frame.mult, payout: frame.payout }
                : b,
            );
          } else if (frame.panel && frame.amount) {
            myBets = [
              ...st.myBets,
              {
                betId: frame.betId,
                panel: frame.panel,
                amount: frame.amount,
                status: "won",
                cashedMult: frame.mult,
                payout: frame.payout,
              },
            ];
          } else {
            myBets = st.myBets;
          }
          const panel = info?.panel ?? existing?.panel ?? frame.panel;
          return {
            balance: frame.balance ?? st.balance,
            myBets,
            pending: frame.reqId ? omitKey(st.pending, frame.reqId) : st.pending,
            panelErrors: panel ? { ...st.panelErrors, [panel]: null } : st.panelErrors,
          };
        });
        get().pushToast(
          "win",
          translate(get().language, "toast.cashedOut", {
            mult: Number(frame.mult).toFixed(2),
            payout: frame.payout,
          }),
        );
        break;
      }
      case "cashout_err": {
        if (frame.reqId) if (frame.reqId) clearPendingTimer(frame.reqId);
        const info = frame.reqId ? s.pending[frame.reqId] : undefined;
        const existing = s.myBets.find((b) => b.betId === frame.betId);
        const panel = info?.panel ?? existing?.panel;
        const message = frame.message || frame.code;
        get().pushToast("error", message);
        set((st) => ({
          pending: frame.reqId ? omitKey(st.pending, frame.reqId) : st.pending,
          panelErrors: info && panel
            ? { ...st.panelErrors, [panel]: message }
            : st.panelErrors,
        }));
        break;
      }
      case "balance":
        set({ balance: frame.amount, currency: frame.currency });
        break;
      case "feed": {
        const list = frame.list;
        set((st) => {
          const betAdds = list.filter((i) => i.type === "bet");
          const addedCents = betAdds.reduce((a, i) => a + Math.round(Number(i.amount) * 100), 0);
          const totalCents = Math.round(Number(st.totalStaked) * 100) + addedCents;
          return {
            feed: [...list, ...st.feed].slice(0, 200),
            betCount: st.betCount + betAdds.length,
            totalStaked: (Math.max(0, totalCents) / 100).toFixed(2),
          };
        });
        break;
      }
      case "chat_msg": {
        set((st) => {
          if (st.chat.some((m) => m.id === frame.id)) return st;
          return {
            chat: [
              ...st.chat,
              { id: frame.id, user: frame.user, text: frame.text, time: frame.time },
            ].slice(-100),
          };
        });
        break;
      }
      case "pong": {
        const rtt = typeof frame.ts === "number" ? Math.max(0, Date.now() - frame.ts) : 0;
        set({ serverOffsetMs: frame.serverTime - Date.now() + rtt / 2 });
        break;
      }
      case "error": {
        if (frame.requestId) clearPendingTimer(frame.requestId);
        const info = frame.requestId ? s.pending[frame.requestId] : undefined;
        const message = frame.message || frame.code;
        get().pushToast("error", message);
        set((st) => ({
          pending: frame.requestId ? omitKey(st.pending, frame.requestId) : st.pending,
          panelErrors: info
            ? { ...st.panelErrors, [info.panel]: message }
            : st.panelErrors,
        }));
        break;
      }
      case "reality_check":
        get().pushToast("info", frame.message);
        break;
      case "notification": {
        const item: NotificationItem = {
          id: frame.id,
          kind: frame.kind,
          title: frame.title,
          body: frame.body,
          data: frame.data,
          read: false,
          time: frame.time,
        };
        set((st) => ({
          notifications: [item, ...st.notifications.filter((n) => n.id !== item.id)].slice(0, 100),
          notificationsUnread: st.notificationsUnread + 1,
        }));
        break;
      }
      case "auto_stopped": {
        set((st) => ({
          autoSessions: { ...st.autoSessions, [frame.panel]: false },
        }));
        get().pushToast(
          "info",
          translate(get().language, "toast.autoStopped", {
            panel: frame.panel,
            reason: frame.reason,
          }),
        );
        break;
      }
      case "ok": {
        const ok = frame as OkFrame;
        if (ok.reqId) clearPendingTimer(ok.reqId);
        const info = s.pending[ok.reqId];
        const panel = ok.panel ?? info?.panel;
        set((st) => {
          const next: Partial<GameStore> = {
            pending: omitKey(st.pending, ok.reqId),
          };
          if (panel) {
            next.panelErrors = { ...st.panelErrors, [panel]: null };
          }
          if (ok.action === "cancel_bet") {
            next.myBets = st.myBets.filter((b) => b.betId !== ok.betId);
          } else if (ok.action === "auto_start" && panel) {
            next.autoSessions = { ...st.autoSessions, [panel]: true };
          } else if (ok.action === "auto_stop" && panel) {
            next.autoSessions = { ...st.autoSessions, [panel]: false };
          }
          return next;
        });
        break;
      }
    }
  },

  setConnected: (connected) => {
    if (!connected) {
      // The server stops auto sessions on disconnect and replies can no longer
      // arrive; never leave a stale in-flight state or phantom auto indicator.
      for (const reqId of pendingTimers.keys()) clearPendingTimer(reqId);
      set({
        connected: false,
        pending: {},
        autoSessions: { 1: false, 2: false },
      });
    } else {
      set({ connected: true });
    }
  },

  pushToast: (kind, text) => {
    const id = toastSeq++;
    set((st) => ({ toasts: [...st.toasts, { id, kind, text }] }));
    setTimeout(() => get().dismissToast(id), 3500);
  },

  dismissToast: (id) =>
    set((st) => ({ toasts: st.toasts.filter((t) => t.id !== id) })),

  beginRequest: (reqId, request) => {
    clearPendingTimer(reqId);
    const timer = setTimeout(() => get().cancelPending(reqId), 15_000);
    pendingTimers.set(reqId, timer);
    set((st) => ({
      pending: { ...st.pending, [reqId]: request },
      panelErrors: { ...st.panelErrors, [request.panel]: null },
    }));
  },

  cancelPending: (reqId) => {
    clearPendingTimer(reqId);
    set((st) => ({ pending: omitKey(st.pending, reqId) }));
  },

  clearPanelError: (panel) =>
    set((st) => ({ panelErrors: { ...st.panelErrors, [panel]: null } })),

  serverNow: () => Date.now() + get().serverOffsetMs,
}));

// Helper to omit a key from a record
function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}
