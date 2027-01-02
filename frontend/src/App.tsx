import { useEffect, useState } from "react";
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
import {
  isNativePlatform,
  isNativePushAvailable,
  hasSeenPushPrimer,
  hasDeclinedPushPrimer,
  setPushHandlers,
  getPushCopy,
  type PushMeta,
  enableNativePush,
  initializeNativePush,
  markPushPrimerSeen,
  getPushPrefs,
  syncPushIdentity,
} from "./lib/push";

/* ========================================================================
   App (Frontend Design Specification §3).

   One CSS grid used at both breakpoints. All visible game screens live
   in components under src/components/; the App shell wires them together
   and handles the Firebase identity handshake, push setup and routing.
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
  // Reconnect when a real (non-anonymous) user signs in/out so the WS session
  // binds to the correct identity. Anonymous Firebase users keep the demo id.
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

  // Push priming: show a short explanation before the Android permission
  // prompt, only on Android and only when the push plugin is available.
  useEffect(() => {
    if (!isNativePlatform() || !isNativePushAvailable()) return;
    if (hasSeenPushPrimer()) return;
    setShowPushPrimer(true);
  }, []);

  // Native push event handlers (receive / tap). Dedupe is handled in lib/push.
  useEffect(() => {
    setPushHandlers({
      onReceive: (meta: PushMeta) => {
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
      onTap: (meta: PushMeta) => {
        setModal(meta.route === "app_update" ? "app_update" : "account_security");
      },
    });
    return () => setPushHandlers({});
  }, []);

  // On later launches, set up native push if the primer was allowed and
  // the permission is already granted.
  useEffect(() => {
    if (!isNativePlatform() || !isNativePushAvailable()) return;
    if (!hasSeenPushPrimer() || hasDeclinedPushPrimer()) return;
    const playerId = useGameStore.getState().playerId || PLAYER.playerId;
    void initializeNativePush({ playerId, prefs: getPushPrefsSafe() });
  }, []);

  // Keep push registration bound to the active identity (demo -> real sign-in,
  // real -> sign-out, or server-derived snapshot identity).
  useEffect(() => {
    if (!playerId) return;
    void syncPushIdentity(playerId);
  }, [playerId]);

  // When the primer allows, request permission and register the token.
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
    markPushPrimerSeen();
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
        </div>
      </div>

      {/* First-run gates: terms, then the ad-consent choice. */}
      {!hasAcceptedAll && <TermsModal onClose={() => setModal(null)} />}
      {hasAcceptedAll && consentGiven === null && (
        <ConsentModal
          onConsentChange={(granted) => (granted ? giveConsent() : withdrawConsent())}
        />
      )}

      {showPushPrimer && (
        <PushPrimerModal onAllow={handlePushPrimerAllow} onDecline={handlePushPrimerDecline} />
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
