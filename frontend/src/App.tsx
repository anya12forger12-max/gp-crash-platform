import { useEffect, useState } from "react";
import { Header } from "./components/Header";
import { HistoryStrip } from "./components/HistoryStrip";
import { GameCanvas } from "./components/GameCanvas";
import { RoundStatus } from "./components/RoundStatus";
import { BetPanel } from "./components/BetPanel";
import { BetsFeed } from "./components/BetsFeed";
import { Chat } from "./components/Chat";
import { RulesModal, FairnessModal, TermsModal } from "./components/Modals";
import { NotificationCenter } from "./components/NotificationCenter";
import { Toasts } from "./components/Toasts";
import { PushPrimerModal } from "./components/PushPrimerModal";
import { connect, disconnect } from "./lib/socket";
import { getFirebaseIdToken, onFirebaseUser, firebaseEnabled } from "./lib/firebase";
import { useT } from "./lib/use-t";
import { useGameStore } from "./lib/store";
import { ConsentModal, useAdConsent } from "./components/ad";
import { AccountControls } from "./components/AccountControls";
import { useGameApi } from "./lib/gameApi";
import { isNativePlatform, isNativePushAvailable, hasSeenPushPrimer, hasDeclinedPushPrimer, setPushHandlers, getPushCopy, getPushPrefs, markPushPrimerSeen, initializeNativePush, enableNativePush } from "./lib/push";

/* ========================================================================
   App (Frontend Design Specification §3).
   Games now connect to backend game-engine service via REST API.
   12 games from Aviator PDF fully integrated with correct gameType mapping.
   ======================================================================== */

const PLAYER = {
  playerId: "demo_player",
  operatorId: import.meta.env.VITE_OPERATOR_ID ?? "op_default",
  roomId: "room_default",
  currency: "INR",
};

type ModalKind =
  | "rules"
  | "fairness"
  | "admin"
  | "notifications"
  | "terms"
  | "app_update"
  | "account_security"
  | null;

// ===== 12 Games from the Aviator PDF =====
const GAME_TYPES = [
  { key: "aviatir", title: "Aviator", desc: "Bet before the plane flies away, cash out before crash" },
  { key: "balloon", title: "Balloon", desc: "Watch the balloon grow, cash out before it pops" },
  { key: "pilot_chicken", title: "Pilot Chicken", desc: "Three risk levels, cash out before leaving" },
  { key: "trader", title: "Trader", desc: "Number moves, cash out at your chosen point" },
  { key: "mines", title: "Mines", desc: "Reveal stars, avoid bombs in 5x5 grid" },
  { key: "goal", title: "Goal", desc: "Football field, pick safe squares to advance" },
  { key: "hilol", title: "HiLo", desc: "Guess if next card is higher, lower, or same" },
  { key: "dice", title: "Dice", desc: "Pick a number, guess if roll will be above or below" },
  { key: "plinko", title: "Plinko", desc: "Disc drops through pegs, land in multiplier slot" },
  { key: "keno", title: "Keno", desc: "Pick numbers, draw 20 from 80, more matches = bigger prize" },
  { key: "keno_80", title: "Keno 80", desc: "Keno with 80 numbers to choose from" },
  { key: "hotline", title: "HotLine", desc: "Quick one-screen betting game" },
];

// ===== API Client =====
const GAME_ENGINE_URL = import.meta.env.VITE_API_URL || "http://localhost:3003";

const gameApi = {
  createSession: async (gameType: string, betAmount: string) => {
    const response = await fetch(`${GAME_ENGINE_URL}/v1/game/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-User-Id": PLAYER.playerId,
      },
      body: JSON.stringify({ game_type: gameType, bet_amount: betAmount }),
    });
    return response.json();
  },

  placeBet: async (sessionId: string, amount: string, cashoutTarget?: string) => {
    if (!sessionId) return { success: false, message: "No active session" };
    const response = await fetch(`${GAME_ENGINE_URL}/v1/game/sessions/${sessionId}/bet`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-User-Id": PLAYER.playerId,
      },
      body: JSON.stringify({ session_id: sessionId, amount, cashout_target: cashoutTarget }),
    });
    return response.json();
  },

  getSession: async (id: string) => {
    const response = await fetch(`${GAME_ENGINE_URL}/v1/game/sessions/${id}`, {
      headers: { "X-User-Id": PLAYER.playerId },
    });
    return response.json();
  },
};

// ===== Game Card Component =====
const GameCard = ({
  key: _key,
  title,
  desc,
  gameType,
}: { key: string; title: string; desc: string; gameType: string }) => {
  const handleStart = async () => {
    const result = await gameApi.createSession(gameType, "100");
    if (result.session_id) {
      alert(`Started ${gameType} session: ${result.session_id}`);
    } else {
      alert("Failed: " + (result.error || "unknown"));
    }
  };

  return (
    <div
      className="game-card"
      onClick={handleStart}
      style={{
        cursor: "pointer",
        border: "1px solid #ddd",
        marginBottom: "10px",
        padding: "15px",
        background: "#fafafa",
      }}
    >
      <h3>{title}</h3>
      <p>{desc}</p>
    </div>
  );
};

// ===== Main App =====
export default function App() {
  const connected = useGameStore((s) => s.connected);
  const playerId = useGameStore((s) => s.playerId);
  const { t } = useT();
  const hasAcceptedAll = useGameStore(
    (s) => s.hasAcceptedTerms && s.hasAcceptedPrivacy && s.hasAcceptedAge,
  );
  const [modal, setModal] = useState<ModalKind>(null);
  const [showPushPrimer, setShowPushPrimer] = useState(false);
  const { consentGiven, giveConsent, withdrawConsent } = useAdConsent();

  // Connect once: Firebase token when configured, sandbox identity otherwise.
  useEffect(() => {
    let cancelled = false;
    let lastKey: string | null = null;

    const connectAs = async (user: { uid: string; isAnonymous: boolean } | null) => {
      const idToken = await getFirebaseIdToken().catch(() => null);
      if (cancelled) return;
      const real = Boolean(user && !user.isAnonymous);
      const playerId = real && user ? user.uid : PLAYER.playerId;
      useGameStore.getState().setIdentity({ playerId, operatorId: PLAYER.operatorId });
      disconnect();
      connect({ ...PLAYER, playerId, idToken: idToken ?? undefined });
    };

    if (!firebaseEnabled) {
      connect({ ...PLAYER });
      return () => {
        cancelled = true;
        disconnect();
      };
    }

    const unsub = onFirebaseUser((user) => {
      if (cancelled) return;
      const real = Boolean(user && !user.isAnonymous);
      const key = real && user ? `real:${user.uid}` : "demo";
      if (lastKey === key) return;
      lastKey = key;
      void connectAs(user ? { uid: user.uid, isAnonymous: user.isAnonymous } : null);
    });
    return () => {
      cancelled = true;
      unsub();
      disconnect();
    };
  }, []);

  // Push priming
  useEffect(() => {
    if (!isNativePlatform() || !isNativePushAvailable()) return;
    if (hasSeenPushPrimer()) return;
    setShowPushPrimer(true);
  }, []);

  useEffect(() => {
    setPushHandlers({
      onReceive: (meta: any) => {
        const copy = getPushCopy(meta.template);
        useGameStore.getState().handleFrame({
          t: "notification",
          id: meta.notificationId,
          kind: meta.category,
          title: copy.title,
          body: copy.body,
          data: { category: meta.category, template: meta.template },
          time: Date.now(),
        } as any);
      },
      onTap: (meta: any) => {
        setModal(meta.route === "app_update" ? "app_update" : "account_security");
      },
    });
    return () => setPushHandlers({});
  }, []);

  useEffect(() => {
    if (!isNativePlatform() || !isNativePushAvailable()) return;
    if (!hasSeenPushPrimer() || hasDeclinedPushPrimer()) return;
    const playerId = useGameStore.getState().playerId || PLAYER.playerId;
    initializeNativePush({ playerId, prefs: getPushPrefs() });
  }, []);

  const handlePushPrimerAllow = async () => {
    markPushPrimerSeen();
    setShowPushPrimer(false);
    const playerId = useGameStore.getState().playerId || PLAYER.playerId;
    const result = await enableNativePush(playerId);
    if (result !== "enabled") {
      console.warn("Push permission not granted", result);
    }
  };

  const handlePushPrimerDecline = () => {
    try {
      localStorage.setItem("aviator_push_primer_declined", "yes");
    } catch {
      /* ignore */
    }
    setShowPushPrimer(false);
  };

  return (
    <div className="app">
      <div className="app-top">
        <Header
          onOpenRules={() => setModal("rules")}
          onOpenFairness={() => setModal("fairness")}
          onOpenAdmin={() => setModal("admin")}
          onOpenNotifications={() => setModal("notifications")}
        />

        {hasAcceptedAll && (
          <div className="account-bar">
            <AccountControls />
          </div>
        )}
      </div>

      <div className="layout">
        <div className="col-main">
          {!connected && <div className="offline-banner">{t("app.reconnecting")}</div>}
          <HistoryStrip />
          <div className="game-stage">
            <GameCanvas />
            <RoundStatus />
          </div>

          <div className="bet-panels">
            <BetPanel panel={1} />
            <BetPanel panel={2} />
          </div>
        </div>

        <div className="col-left">
          <BetsFeed />
          <Chat />
          <div className="games-section">
            <h2>Play Games</h2>
            <div className="games-grid">
              {GAME_TYPES.map((g) => (
                <GameCard
                  key={g.key}
                  title={g.title}
                  desc={g.desc}
                  gameType={g.key}
                />
              ))}
            </div>
          </div>
        </div>
      </div>

      {!hasAcceptedAll && <TermsModal onClose={() => setModal(null)} />}
      {hasAcceptedAll && consentGiven === null && (
        <ConsentModal
          onConsentChange={(granted) =>
            granted ? giveConsent() : withdrawConsent()
          }
        />
      )}

      {showPushPrimer && (
        <PushPrimerModal
          onAllow={handlePushPrimerAllow}
          onDecline={handlePushPrimerDecline}
        />
      )}

      {hasAcceptedAll && modal === "rules" && <RulesModal onClose={() => setModal(null)} />}
      {hasAcceptedAll && modal === "fairness" && <FairnessModal onClose={() => setModal(null)} />}
      {hasAcceptedAll && modal === "notifications" && (
        <NotificationCenter onClose={() => setModal(null)} />
      )}
      {hasAcceptedAll && modal === "app_update" && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setModal(null)}>
          <div className="modal" role="dialog" aria-modal="true">
            <div className="close-row">
              <h2>App update available</h2>
              <button className="modal-close" onClick={() => setModal(null)} aria-label="Close">×</button>
            </div>
            <p style={{ fontSize: 14, color: "var(--text-muted)" }}>
              A new version of the app is available.
            </p>
          </div>
        </div>
      )}
      {hasAcceptedAll && modal === "account_security" && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setModal(null)}>
          <div className="modal" role="dialog" aria-modal="true">
            <div className="close-row">
              <h2>Account security alert</h2>
              <button className="modal-close" onClick={() => setModal(null)} aria-label="Close">×</button>
            </div>
            <p style={{ fontSize: 14, color: "var(--text-muted)" }}>
              Your account has a security or status update.
            </p>
          </div>
        </div>
      )}

      <Toasts />
    </div>
  );
}
