// Frontend App with Backend-Connected Games
import { useState, useEffect } from "react";
import { Header } from "./components/Header";
import { HistoryStrip } from "./components/HistoryStrip";
import { GameCanvas } from "./components/GameCanvas";
import { RoundStatus } from "./components/RoundStatus";
import { BetPanel } from "./components/BetPanel";
import { BetsFeed } from "./components/BetsFeed";
import { Chat } from "./components/Chat";
import { RulesModal, FairnessModal, TermsModal } from "./components/Modals";
import { AdminConsole } from "./components/AdminConsole";
import { NotificationCenter } from "./components/NotificationCenter";
import { Toasts } from "./components/Toasts";
import { PushPrimerModal } from "./components/PushPrimerModal";
import { connect, disconnect } from "./lib/socket";
import { getFirebaseIdToken, onFirebaseUser, firebaseEnabled } from "./lib/firebase";
import { useT } from "./lib/use-t";
import { useGameStore } from "./lib/store";
import { ConsentModal, useAdConsent } from "./components/ad";
import { AccountControls } from "./components/AccountControls";

/* ========================================================================
   App (Frontend Design Specification §3).
   Games now connect to backend game-engine service via REST API.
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

function getPushPrefsSafe(): ReturnType<typeof getPushPrefs> {
  try {
    return getPushPrefs();
  } catch {
    return { appUpdates: true, accountSecurity: true };
  }
}

// ===== Game State =====
interface GameSession {
  id: string;
  game_type: string;
  multiplier: number;
  status: "waiting" | "flying" | "crashed" | "settled";
  created_at: string;
  bet_amount: string;
  cashout_target?: string;
}

// ===== API Client for Game Engine =====
const GAME_ENGINE_URL = import.meta.env.VITE_API_URL || "http://localhost:3003";

const gameApi = {
  async createSession(gameType: string, betAmount: string) {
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

  async placeBet(sessionId: string, amount: string, cashoutTarget?: string) {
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

  async getSession(sessionId: string) {
    const response = await fetch(`${GAME_ENGINE_URL}/v1/game/sessions/${sessionId}`, {
      headers: {
        "X-User-Id": PLAYER.playerId,
      },
    });
    return response.json();
  },

  async listSessions() {
    const response = await fetch(`${GAME_ENGINE_URL}/v1/game/sessions`, {
      headers: {
        "X-User-Id": PLAYER.playerId,
      },
    });
    return response.json();
  },
};

// ===== Game Cards Component =====
interface GameCardProps {
  gameType: string;
  title: string;
  description: string;
}

const GameCard: React.FC<GameCardProps> = ({ gameType, title, description }) => {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const { activeSession, isConnected } = useGameStore((s) => ({
    activeSession: s.activeSession,
    isConnected: s.isConnected,
  }));

  const handleStartGame = async () => {
    try {
      // Disable button while creating session
      setSessionId(null); // reset
      
      const result = await gameApi.createSession(gameType, "100");
      
      if (result.session_id) {
        setSessionId(result.session_id);
        
        // Auto-join the session
        await gameApi.getSession(result.session_id);
        
        // Store in game state
        useGameStore.getState().setActiveSession({
          ...result,
          status: "waiting" as const,
          bet_amount: "100",
        });
      } else {
        alert("Failed to create session: " + (result.error || "unknown"));
      }
    } catch (err) {
      console.error("Failed to create game session:", err);
      alert("Error connecting to game server");
    }
  };

  const handlePlaceBet = async (amount: string) => {
    if (!sessionId) return;
    
    try {
      const result = await gameApi.placeBet(sessionId, amount);
      if (result.multiplier !== undefined) {
        // Update session with result
        useGameStore.getState().setActiveSession({
          ...activeSession,
          multiplier: result.multiplier,
          status: result.crashed ? "crashed" : "settled",
        });
      }
      if (result.message) {
        alert(result.message);
      }
    } catch (err) {
      console.error("Failed to place bet:", err);
      alert("Error placing bet");
    }
  };

  const handleCashout = async () => {
    if (!sessionId) return;
    
    try {
      const result = await gameApi.placeBet(sessionId, "100", "auto");
      if (result.multiplier !== undefined) {
        useGameStore.getState().setActiveSession({
          ...activeSession,
          multiplier: result.multiplier,
          status: "settled",
        });
      }
      if (result.message) {
        alert(result.message);
      }
    } catch (err) {
      console.error("Failed to cash out:", err);
      alert("Error cashing out");
    }
  };

  return (
    <div
      className="game-card"
      onClick={handleStartGame}
      style={{
        cursor: isConnected ? "pointer" : "not-allowed",
        borderColor: isConnected ? "" : "#666",
      }}
    >
      <h3>{title}</h3>
      <p>{description}</p>
    </div>
  );
};

// ===== Main App =====
function App() {
  const connected = useGameStore((s) => s.connected);
  const { t } = useT();
  const hasAcceptedAll = useGameStore(
    (s) => s.hasAcceptedTerms && s.hasAcceptedPrivacy && s.hasAcceptedAge,
  );
  const [modal, setModal] = useState<ModalKind>(null);
  const [showPushPrimer, setShowPushPrimer] = useState(false);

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
    void initializeNativePush({ playerId, prefs: getPushPrefsSafe() });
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

  // Game types and their titles/descriptions
  const gameCards: Array<{ gameType: string; title: string; description: string }> = [
    { gameType: "aviatior", title: "Aviator", description: "Bet before the plane flies away, cash out before crash" },
    { gameType: "balloon", title: "Balloon", description: "Watch the balloon grow, cash out before it pops" },
    { gameType: "pilot_chicken", title: "Pilot Chicken", description: "Three risk levels, cash out before leaving" },
    { gameType: "trader", title: "Trader", description: "Number moves, cash out at your chosen point" },
    { gameType: "mines", title: "Mines", description: "Reveal stars, avoid bombs in 5x5 grid" },
    { gameType: "goal", title: "Goal", description: "Football field, pick safe squares to advance" },
    { gameType: "hilol", title: "HiLo", description: "Guess if next card is higher, lower, or same" },
    { gameType: "dice", title: "Dice", description: "Pick a number, guess if roll will be above or below" },
    { gameType: "plinko", title: "Plinko", description: "Disc drops through pegs, land in multiplier slot" },
    { gameType: "keno", title: "Keno", description: "Pick numbers, draw 20 from 80, more matches = bigger prize" },
    { gameType: "keno_80", title: "Keno 80", description: "Keno with 80 numbers to choose from" },
    { gameType: "hotline", title: "HotLine", description: "Quick one-screen betting game" },
  ];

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
          {/* Integrated Games Section */}
          <div className="games-section">
            <h2>Play Games</h2>
            <div className="games-grid">
              {gameCards.map((card) => (
                <GameCard
                  key={card.gameType}
                  gameType={card.gameType}
                  title={card.title}
                  description={card.description}
                />
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* First-run gates: terms, then the ad-consent choice. */}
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
      {hasAcceptedAll && modal === "admin" && <AdminConsole onClose={() => setModal(null)} />}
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

export default App;
