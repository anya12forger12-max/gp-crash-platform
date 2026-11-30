import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { useEffect, useRef, useState } from "react";
import { Money, OfflineBanner, Badge, useDialogFocus } from "@gp/ui";
import { Home, Plane, Wallet as WalletIcon, History, Menu as MenuIcon, LogOut, User as UserIcon, Disc, Bell } from "lucide-react";
import type { RootState, AppDispatch } from "../app/store.js";
import { connectivityChanged } from "../app/store.js";
import { logoutSession } from "../lib/logout.js";
import { exitApp, onBackButton, onNetworkChange, setStatusBarStyle, showToast } from "../lib/native-bridge.js";
import { decideNativeBack } from "../lib/native-back.js";
import { NotificationBell } from "./notification-bell.js";
import { NotificationPanel } from "./notification-panel.js";
import { RulesDialog } from "../features/rules/rules-dialog.js";

// Five tabs plus the menu button fill the six-column bottom bar without
// overflowing on a 360 px screen. Blackjack and poker stay one tap away through
// the home screen and the rooms drawer.
const NAV = [
  // The public Vegas landing stays at `/` for everyone; signed-in players use
  // the dedicated lobby so the bottom-bar Home tab never shows Sign In CTAs.
  { to: "/lobby", label: "Home", icon: Home },
  { to: "/crash", label: "Crash", icon: Plane },
  { to: "/roulette", label: "Roulette", icon: Disc },
  { to: "/wallet", label: "Wallet", icon: WalletIcon },
  { to: "/history", label: "History", icon: History },
] as const;

const DRAWER_LINKS = [
  { to: "/profile", label: "Profile", icon: UserIcon },
  { to: "/social", label: "Social Hub", icon: UserIcon },
  { to: "/rooms", label: "Rooms", icon: UserIcon },
  { to: "/tournaments", label: "Tournaments", icon: UserIcon },
  { to: "/wallet", label: "Wallet & Transactions", icon: WalletIcon },
  { to: "/history", label: "Bet History", icon: History },
  { to: "/fairness", label: "Provably Fair", icon: UserIcon },
  { to: "/responsible-gaming", label: "Play Responsibly", icon: UserIcon },

  { to: "/vip", label: "VIP Club", icon: UserIcon },
  { to: "/referral", label: "Refer & Earn", icon: UserIcon },
  { to: "/leaderboard", label: "Leaderboard", icon: UserIcon },
  { to: "/settings", label: "Settings", icon: UserIcon },
  { to: "/notifications", label: "Notifications", icon: Bell },
] as const;

export function AppShell({ children }: { children: React.ReactNode }) {
  const dispatch = useDispatch<AppDispatch>();
  const { balance, currency, online, user, theme } = useSelector((s: RootState) => s.session);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const lastBackAt = useRef(0);
  // The drawer is modal when open: keep Tab inside it and restore focus to the
  // opener on close, matching Dialog/Sheet in the shared UI package.
  const drawerRef = useDialogFocus<HTMLElement>(drawerOpen, () => setDrawerOpen(false));

  // Connectivity drives the offline banner and disables money actions. Use the
  // Capacitor Network plugin in the APK; window events alone miss device-only
  // network transitions inside the WebView.
  useEffect(() => onNetworkChange((status) => dispatch(connectivityChanged(status.connected))), [dispatch]);

  // Keep <html data-theme> and the browser chrome in sync from anywhere in the
  // app. The Settings-only useTheme() hook stops listening once you navigate
  // away, which left a "system" theme stuck after an OS preference change and
  // never updated the Android status-bar colour.
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      const resolved =
        theme === "system" ? (media.matches ? "light" : "dark") : theme;
      document.documentElement.dataset.theme = resolved;
      // Style names the icon tone: light icons for dark themes, dark for light.
      void setStatusBarStyle(resolved === "light" ? "dark" : "light");
      const meta = document.querySelector('meta[name="theme-color"]');
      meta?.setAttribute(
        "content",
        resolved === "light"
          ? "#F5F7FA"
          : resolved === "aviator"
            ? "#0A192F"
            : resolved === "cyberpunk"
              ? "#050510"
              : "#0B0E14",
      );
    };
    apply();
    if (theme !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  // Android back: close what is on top before navigating; exit only from the
  // lobby and only after a second deliberate press.
  useEffect(() => onBackButton(() => {
    const action = decideNativeBack({
      pathname: location.pathname,
      hasDialog: Boolean(document.querySelector('[role="dialog"]')),
      drawerOpen,
      notificationsOpen,
      rulesOpen,
      lastBackAt: lastBackAt.current,
      now: Date.now(),
    });
    switch (action.kind) {
      case "closeDialog":
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        break;
      case "closeOverlay":
        setRulesOpen(false);
        setNotificationsOpen(false);
        setDrawerOpen(false);
        break;
      case "navigateBack":
        navigate(-1);
        break;
      case "warn":
        lastBackAt.current = Date.now();
        void showToast("Press again to exit");
        break;
      case "exit":
        lastBackAt.current = 0;
        void exitApp();
        break;
    }
  }), [location.pathname, drawerOpen, notificationsOpen, rulesOpen, navigate]);

  return (
    <div className="gp-app-shell flex h-full flex-col bg-[var(--bg)]">
      <header className="gp-topbar safe-top sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="flex h-[var(--topbar-h)] items-center gap-2 px-3">
          <button
            type="button"
            aria-label="Open menu"
            onClick={() => setDrawerOpen(true)}
            className="gp-pressable gp-focus-ring flex h-11 w-11 items-center justify-center rounded-[var(--radius-input)] text-[var(--text)]"
          >
            <MenuIcon size={22} />
          </button>

          <button
            type="button"
            onClick={() => navigate("/")}
            className="gp-pressable gp-focus-ring flex min-h-11 min-w-11 items-center gap-2 text-[var(--text-lg)] font-extrabold tracking-tight"
          >
            <span
              aria-hidden
              className="gp-logo gp-logo-halo grid h-9 w-9 place-items-center rounded-xl text-lg"
              style={{ background: "linear-gradient(135deg, var(--primary), var(--mult-high))" }}
            >
              ✈️
            </span>
            <span>Aviator</span>
          </button>

          <div className="flex-1" />

          <button
            type="button"
            onClick={() => navigate("/wallet")}
            className="gp-pressable gp-focus-ring flex h-11 items-center gap-2 rounded-[var(--radius-chip)] border border-[var(--border)] bg-[var(--surface-2)] px-3"
          >
            <Money value={balance} currency={currency} size="sm" sign="none" />
          </button>

          <button
            type="button"
            onClick={() => navigate("/wallet/deposit/crypto")}
            className="gp-pressable gp-focus-ring gp-glow-success h-11 rounded-[var(--radius-chip)] px-4 text-[var(--text-sm)] font-bold text-white"
            style={{ background: "var(--success)" }}
          >
            Deposit
          </button>

          <NotificationBell
            open={notificationsOpen}
            onOpen={() => setNotificationsOpen(true)}
          />
        </div>
        <OfflineBanner online={online} />
      </header>

      <main className="no-scrollbar flex-1 overflow-y-auto pb-[calc(var(--bottomnav-h)+env(safe-area-inset-bottom,0px))]">
        {children}
      </main>

      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)]">
        <div className="grid h-[var(--bottomnav-h)] grid-cols-6">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end
              className={({ isActive }) =>
                `gp-nav-indicator gp-pressable gp-focus-ring flex min-h-[var(--tap-min)] flex-col items-center justify-center gap-0.5 text-[var(--text-xs)] font-semibold ${
                  isActive ? "text-[var(--primary)]" : "text-[var(--text-muted)]"
                }`
              }
            >
              <Icon size={20} />
              {label}
            </NavLink>
          ))}
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="gp-pressable gp-focus-ring flex min-h-[var(--tap-min)] flex-col items-center justify-center gap-0.5 text-[var(--text-xs)] font-semibold text-[var(--text-muted)]"
          >
            <MenuIcon size={20} />
            Menu
          </button>
        </div>
      </nav>

      {drawerOpen ? (
        <div className="fixed inset-0 z-50">
          <button
            type="button"
            aria-label="Close menu"
            tabIndex={-1}
            onClick={() => setDrawerOpen(false)}
            className="gp-backdrop absolute inset-0 bg-black/60"
          />
          <aside
            ref={drawerRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Main menu"
            className="gp-panel absolute inset-y-0 left-0 flex w-[82%] max-w-xs flex-col border-r border-[var(--border)] bg-[var(--surface)]"
            style={{ animation: "drawer-in var(--dur-sheet) var(--ease)" }}
          >
            <div className="safe-top flex items-center gap-3 border-b border-[var(--border)] p-4">
              <div
                aria-hidden
                className="gp-logo gp-logo-halo grid h-12 w-12 place-items-center rounded-full text-xl"
                style={{ background: "linear-gradient(135deg, var(--primary), var(--mult-mid))" }}
              >
                🤑
              </div>
              <div className="min-w-0">
                <p className="truncate text-[var(--text-base)] font-bold">{user?.username ?? "Guest"}</p>
                <Badge tone="warning">{user?.vipTier ?? "Bronze"} VIP</Badge>
              </div>
            </div>

            <nav className="flex-1 overflow-y-auto p-2">
              {DRAWER_LINKS.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  onClick={() => setDrawerOpen(false)}
                  className="gp-pressable gp-focus-ring gp-selectable flex min-h-[var(--tap-min)] items-center gap-3 rounded-[var(--radius-input)] px-3 text-[var(--text-base)] font-semibold text-[var(--text)] hover:bg-[var(--surface-2)]"
                >
                  <Icon size={18} className="text-[var(--text-muted)]" />
                  {label}
                </NavLink>
              ))}
              <button
                type="button"
                onClick={() => {
                  setDrawerOpen(false);
                  navigate("/settings");
                }}
                className="gp-pressable gp-focus-ring flex min-h-[var(--tap-min)] w-full items-center gap-3 rounded-[var(--radius-input)] px-3 text-[var(--text-base)] font-semibold hover:bg-[var(--surface-2)]"
              >
                <span aria-hidden>🎨</span>
                Theme
              </button>
              <button
                type="button"
                onClick={() => {
                  setDrawerOpen(false);
                  setRulesOpen(true);
                }}
                className="gp-pressable gp-focus-ring flex min-h-[var(--tap-min)] w-full items-center gap-3 rounded-[var(--radius-input)] px-3 text-[var(--text-base)] font-semibold hover:bg-[var(--surface-2)]"
              >
                <span aria-hidden>📖</span>
                Rules &amp; RTP
              </button>
            </nav>

            <button
              type="button"
              onClick={async () => {
                await logoutSession(dispatch);
                setDrawerOpen(false);
                navigate("/login");
              }}
              className="gp-pressable gp-focus-ring safe-bottom flex min-h-[var(--tap-min)] items-center gap-3 border-t border-[var(--border)] px-4 text-[var(--text-base)] font-bold text-[var(--danger)]"
            >
              <LogOut size={18} />
              Logout
            </button>
          </aside>
        </div>
      ) : null}

      <NotificationPanel
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
      />

      <RulesDialog open={rulesOpen} onClose={() => setRulesOpen(false)} />
    </div>
  );
}
