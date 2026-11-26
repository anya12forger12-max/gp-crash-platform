import { NavLink, useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { useEffect, useRef, useState } from "react";
import { Money, OfflineBanner, Badge, Avatar, useEscape, useFocusTrap, useScrollLock } from "@gp/ui";
import {
  Home,
  Plane,
  Wallet as WalletIcon,
  History,
  Menu as MenuIcon,
  LogOut,
  User as UserIcon,
  LifeBuoy,
  Disc,
  Bell,
  ShieldCheck,
  Gift,
  Trophy,
  Settings,
  Crown,
  Heart,
  Moon,
  Sun,
  Compass,
  Coins,
  ChevronRight,
  Search,
  Sparkles,
} from "lucide-react";
import type { RootState, AppDispatch } from "../app/store.js";
import { connectivityChanged, themeChanged } from "../app/store.js";
import { NotificationBell } from "./notification-bell.js";
import { NotificationPanel } from "./notification-panel.js";
import { CommandPalette } from "./command-palette.js";
import { setStatusBarStyle } from "../lib/native-bridge.js";
import { logoutSession } from "../lib/logout.js";

const NAV = [
  { to: "/", label: "Home", icon: Home },
  { to: "/crash", label: "Crash", icon: Plane },
  { to: "/roulette", label: "Roulette", icon: Disc },
  { to: "/wallet", label: "Wallet", icon: WalletIcon },
  { to: "/history", label: "History", icon: History },
] as const;

const DRAWER_LINKS = [
  { to: "/command", label: "AI Command Center", icon: Sparkles },
  { to: "/discover", label: "Discover games", icon: Compass },
  { to: "/personalization", label: "Personalization (local preview)", icon: Settings },
  { to: "/rewards", label: "Rewards", icon: Gift },
  { to: "/promotions", label: "Promotions", icon: Trophy },
  { to: "/profile", label: "Profile", icon: UserIcon },
  { to: "/wallet", label: "Wallet & transactions", icon: WalletIcon },
  { to: "/history", label: "Bet history", icon: History },
  { to: "/fairness", label: "Provably fair", icon: ShieldCheck },
  { to: "/responsible-gaming", label: "Play responsibly", icon: Heart },
  { to: "/vip", label: "VIP club", icon: Crown },
  { to: "/referral", label: "Refer & earn", icon: Gift },
  { to: "/leaderboard", label: "Leaderboard", icon: Trophy },
  { to: "/slot", label: "Slot", icon: Coins },
  { to: "/support", label: "Help & support", icon: LifeBuoy },
  { to: "/settings", label: "Settings", icon: Settings },
  { to: "/notifications", label: "Notifications", icon: Bell },
] as const;

const THEME_CYCLE = {
  dark: { next: "light", label: "Light theme", icon: Sun },
  light: { next: "aviator", label: "Aviator theme", icon: Compass },
  aviator: { next: "dark", label: "Dark theme", icon: Moon },
  system: { next: "dark", label: "Dark theme", icon: Moon },
} as const;

export function AppShell({ children }: { children: React.ReactNode }) {
  const dispatch = useDispatch<AppDispatch>();
  const { balance, currency, online, user, theme } = useSelector((s: RootState) => s.session);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  useEscape(() => setDrawerOpen(false), drawerOpen);
  useScrollLock(drawerOpen);
  useFocusTrap(drawerRef, drawerOpen);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const navigate = useNavigate();

  // The command bar is reachable from anywhere in the authenticated app.
  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);

  // connectivity drives the offline banner and disables money actions
  useEffect(() => {
    const on = () => dispatch(connectivityChanged(true));
    const off = () => dispatch(connectivityChanged(false));
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, [dispatch]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      const resolved = theme === "system" ? (media.matches ? "light" : "dark") : theme;
      document.documentElement.dataset.theme = resolved;
      document.querySelector('meta[name="theme-color"]')
        ?.setAttribute("content", resolved === "light" ? "#F5F7FA" : resolved === "aviator" ? "#07162D" : "#0B0E14");
      // keep the Android status bar in the same palette as the app
      void setStatusBarStyle(resolved === "light" ? "dark" : "light");
    };
    apply();
    // A player can leave the OS theme switched while the app is open. Settings
    // listens for this, but the shell owns the document theme on every screen.
    if (theme === "system") media.addEventListener("change", apply);
    return () => {
      if (theme === "system") media.removeEventListener("change", apply);
    };
  }, [theme]);

  const themeAction = THEME_CYCLE[theme];

  return (
    <div className="relative flex h-full flex-col bg-transparent">
      <div className="app-atmosphere" aria-hidden>
        <span className="aurora-orb left-[-10%] top-[8%] h-64 w-64 bg-[var(--primary)]" />
        <span className="aurora-orb bottom-[6%] right-[-12%] h-72 w-72 bg-[var(--accent-2)]" />
      </div>

      <a
        href="#main-content"
        className="sr-only z-[70] rounded-md bg-[var(--primary)] px-3 py-2 font-bold text-white focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>

      <header className="safe-top glass sticky top-0 z-[var(--z-header)] border-b">
        <div className="mx-auto flex h-[var(--topbar-h)] w-full max-w-5xl items-center gap-2 px-3">
          <button
            type="button"
            aria-label="Open menu"
            onClick={() => setDrawerOpen(true)}
            className="glass grid h-11 w-11 place-items-center rounded-[var(--radius-input)] text-[var(--text)] transition-colors hover:border-[var(--primary)]"
          >
            <MenuIcon size={21} />
          </button>

          <button
            type="button"
            onClick={() => navigate("/")}
            className="flex items-center gap-2 font-display text-[var(--text-lg)] font-extrabold tracking-tight"
          >
            <span aria-hidden className="grid h-9 w-9 place-items-center rounded-xl bg-brand text-white shadow-glow">
              <Plane size={18} strokeWidth={2.2} />
            </span>
            <span className="hidden sm:inline">Aviator<span className="text-[var(--accent)]">.</span></span>
          </button>

          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            aria-label="Open command bar"
            aria-keyshortcuts="Control+K Meta+K"
            className="glass flex h-11 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-chip)] px-3 text-left text-[var(--text-muted)] transition-colors hover:border-[var(--primary)] sm:max-w-xs"
          >
            <Search size={16} className="shrink-0" aria-hidden />
            <span className="truncate text-[var(--text-sm)]">Search or run a command…</span>
            <kbd className="ml-auto hidden shrink-0 rounded border border-[var(--hairline)] px-1.5 py-0.5 text-[10px] font-bold sm:block">⌘K</kbd>
          </button>

          <div className="hidden flex-1 sm:block" />

          <button
            type="button"
            onClick={() => navigate("/wallet")}
            aria-live="polite"
            className="glass flex h-11 items-center gap-2 rounded-[var(--radius-chip)] px-3 transition-colors hover:border-[var(--primary)]"
          >
            <Coins size={15} className="text-[var(--warning)]" />
            <Money value={balance} currency={currency} size="sm" sign="none" />
          </button>

          <button
            type="button"
            onClick={() => navigate("/wallet/deposit/crypto")}
            className="hidden h-11 rounded-[var(--radius-chip)] bg-success px-4 font-display text-[var(--text-sm)] font-bold text-[var(--on-success)] shadow-glow-success transition-transform hover:-translate-y-0.5 sm:block"
          >
            Deposit
          </button>

          <NotificationBell onOpen={() => setNotificationsOpen(true)} expanded={notificationsOpen} />
        </div>
        <OfflineBanner online={online} />
      </header>

      <main
        id="main-content"
        className="relative z-10 mx-auto w-full max-w-5xl flex-1 overflow-y-auto pb-[calc(var(--bottomnav-h)+env(safe-area-inset-bottom,0px)+16px)]"
      >
        {children}
      </main>

      <nav
        aria-label="Primary"
        className="safe-bottom glass fixed inset-x-0 bottom-0 z-[var(--z-nav)] border-t shadow-lg"
      >
        <div className="mx-auto grid h-[var(--bottomnav-h)] max-w-5xl grid-cols-6">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) =>
                `group relative flex min-h-[var(--tap-min)] flex-col items-center justify-center gap-1 text-[10px] font-bold transition-colors ${
                  isActive ? "text-[var(--primary)]" : "text-[var(--text-muted)] hover:text-[var(--text)]"
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    aria-hidden
                    className={`absolute top-0 h-0.5 w-8 rounded-full bg-brand transition-opacity ${isActive ? "opacity-100" : "opacity-0"}`}
                  />
                  <Icon size={20} strokeWidth={isActive ? 2.4 : 1.8} />
                  {label}
                </>
              )}
            </NavLink>
          ))}
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="flex min-h-[var(--tap-min)] flex-col items-center justify-center gap-1 text-[10px] font-bold text-[var(--text-muted)] transition-colors hover:text-[var(--text)]"
          >
            <MenuIcon size={20} strokeWidth={1.8} />
            More
          </button>
        </div>
      </nav>

      {drawerOpen ? (
        <div className="fixed inset-0 z-[var(--z-overlay)]">
          <button
            type="button"
            aria-label="Close menu"
            onClick={() => setDrawerOpen(false)}
            className="absolute inset-0 animate-fade-in bg-black/65 backdrop-blur-sm"
          />
          <aside
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            className="glass absolute inset-y-0 left-0 flex w-[86%] max-w-xs animate-drawer-in flex-col border-r shadow-lg"
          >
            <div className="safe-top flex items-center gap-3 border-b border-[var(--hairline)] p-4">
              <Avatar name={user?.username ?? "Guest"} size={46} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-display text-[var(--text-base)] font-bold">{user?.username ?? "Guest"}</p>
                <Badge tone="warning">{user?.vipTier ?? "Bronze"} VIP</Badge>
              </div>
              <button
                type="button"
                aria-label="Close menu"
                onClick={() => setDrawerOpen(false)}
                className="grid h-10 w-10 place-items-center rounded-lg border border-[var(--border)]"
              >
                ×
              </button>
            </div>

            <nav aria-label="More" className="flex-1 overflow-y-auto p-2">
              {DRAWER_LINKS.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  onClick={() => setDrawerOpen(false)}
                  className={({ isActive }) =>
                    `flex min-h-[var(--tap-min)] items-center gap-3 rounded-[var(--radius-input)] px-3 text-[var(--text-sm)] font-semibold transition-colors ${
                      isActive
                        ? "bg-[color-mix(in_srgb,var(--primary)_16%,transparent)] text-[var(--primary)]"
                        : "text-[var(--text)] hover:bg-[var(--surface-2)]"
                    }`
                  }
                >
                  <Icon size={18} className="shrink-0 text-[var(--text-muted)]" />
                  <span className="flex-1">{label}</span>
                  <ChevronRight size={14} className="text-[color-mix(in_srgb,var(--text-muted)_60%,transparent)]" />
                </NavLink>
              ))}
              <button
                type="button"
                onClick={() => dispatch(themeChanged(themeAction.next))}
                className="flex min-h-[var(--tap-min)] w-full items-center gap-3 rounded-[var(--radius-input)] px-3 text-[var(--text-sm)] font-semibold transition-colors hover:bg-[var(--surface-2)]"
              >
                <themeAction.icon size={18} className="shrink-0 text-[var(--text-muted)]" />
                <span className="flex-1 text-left">{themeAction.label}</span>
              </button>
            </nav>

            <button
              type="button"
              onClick={() => {
                setDrawerOpen(false);
                void logoutSession(dispatch).finally(() => navigate("/login"));
              }}
              className="safe-bottom flex min-h-[var(--tap-min)] items-center gap-3 border-t border-[var(--hairline)] px-4 text-[var(--text-base)] font-bold text-[var(--danger)]"
            >
              <LogOut size={18} />
              Logout
            </button>
          </aside>
        </div>
      ) : null}

      <NotificationPanel open={notificationsOpen} onClose={() => setNotificationsOpen(false)} />
      <CommandPalette open={commandOpen} onClose={() => setCommandOpen(false)} />
    </div>
  );
}
