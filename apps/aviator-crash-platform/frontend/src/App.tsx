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
import { getFirebaseIdToken, onFirebaseUser } from "./lib/firebase";
import { useT } from "./lib/use-t";
import { useGameStore } from "./lib/store";
import { ConsentModal, useAdConsent } from "./components/ad";
import { AccountControls } from "./components/AccountControls";
import {
  requestPermission,
  listenForNotifications,
  configureNotificationChannels,
  buildNotificationPayload,
  getChannelIdForType,
  PushType,
  isNativePlatform,
  isNativePushAvailable,
  hasSeenPushPrimer,
  hasDeclinedPushPrimer,
  setPushHandlers,
  getPushCopy,
  type PushMeta,
  enableNativePush,
  markPushPrimerSeen,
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
    getFirebaseIdToken()
      .catch(() => null)
      .then((idToken) => {
        if (cancelled) return;
        connect({ ...PLAYER, idToken: idToken ?? undefined });
      });
    return () => {
      cancelled = true;
      disconnect();
    };
  }, []);

  // Real (email/password) sign-in: set the identity used by push registration
  // and the notification center. Anonymous/demo users keep the sandbox id.
  useEffect(() => {
    const unsub = onFirebaseUser((user) => {
      if (!user) return;
      useGameStore.getState().setIdentity({
        playerId: user.uid,
        operatorId: import.meta.env.VITE_OPERATOR_ID ?? "op_default",
      });
    });
    return unsub;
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
    try {
      localStorage.setItem("aviator_push_primer_declined", "yes");
    } catch {
      /* ignore */
    }
    setShowPushPrimer(false);
  };

  return (
    <div className="app">
      <Header
        onOpenRules={() => setModal("rules")}
        onOpenFairness={() => setModal("fairness")}
        onOpenAdmin={() => setModal("admin")}
        onOpenNotifications={() => setModal("notifications")}
      />

      {hasAcceptedAll && <AccountControls />}

      <div className="layout">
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

        <div className="mobile-only" style={{ display: "contents" }}>
          <div className="layout-mobile">
            <BetsFeed />
            <Chat />
          </div>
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
