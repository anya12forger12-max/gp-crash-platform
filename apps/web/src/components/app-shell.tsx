import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { Fragment, useEffect, useRef, useState } from "react";
import { Money, OfflineBanner, Avatar, useEscape, useFocusTrap, useScrollLock } from "@gp/ui";
import { BrandBadge, BrandDivider, BrandLogo } from "./brand/index.js";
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
  Target,
  Settings,
  Crown,
  Heart,
  Moon,
  Sun,
  Compass,
  Coins,
  ChevronRight,
} from "lucide-react";
import type { RootState, AppDispatch } from "../app/store.js";
import { connectivityChanged, themeChanged } from "../app/store.js";
import { NotificationBell } from "./notification-bell.js";
import { NotificationPanel } from "./notification-panel.js";
import { setStatusBarStyle } from "../lib/native-bridge.js";
import { logoutSession } from "../lib/logout.js";
import { prefetchRoute } from "../app/route-prefetch.js";
import { routeLabel } from "../app/environments.js";

const NAV = [
  { to: "/", label: "Home", icon: Home },
  { to: "/crash", label: "Crash", icon: Plane },
  { to: "/roulette", label: "Roulette", icon: Disc },
  { to: "/wallet", label: "Wallet", icon: WalletIcon },
  { to: "/history", label: "History", icon: History },
] as const;

const DRAWER_LINKS = [
  { to: "/profile", label: "Profile", icon: UserIcon },
  { to: "/wallet", label: "Wallet & transactions", icon: WalletIcon },
  { to: "/history", label: "Bet history", icon: History },
  { to: "/fairness", label: "Provably fair", icon: ShieldCheck },
  { to: "/responsible-gaming", label: "Play responsibly", icon: Heart },
  { to: "/vip", label: "VIP club", icon: Crown },
  { to: "/referral", label: "Refer & earn", icon: Gift },
  { to: "/leaderboard", label: "Leaderboard", icon: Trophy },
  { to: "/progression", label: "Progression", icon: Target },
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

const SEGMENT_LABELS: Record<string, string> = {
  games: "Games",
  wallet: "Wallet",
  history: "History",
  profile: "Profile",
  settings: "Settings",
  vip: "VIP club",
  leaderboard: "Leaderboard",
  blackjack: "Blackjack",
  roulette: "Roulette",
  poker: "Poker",
  slot: "Slot",
  crash: "Crash",
  progression: "Progression",
};

function segmentLabel(segment: string): string {
  return (
    SEGMENT_LABELS[segment] ??
    segment.replace(/-/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase())
  );
}

/** Breadcrumbs animate in with the route stage and never gate interaction. */
function Breadcrumbs() {
  const { pathname } = useLocation();
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb" className="neo-breadcrumb mb-3 flex flex-wrap items-center gap-1 text-[var(--text-xs)] text-[var(--text-muted)]">
      <NavLink to="/" className="transition-colors hover:text-[var(--text)]">
        Home
      </NavLink>
      {segments.map((segment, index) => {
        const last = index === segments.length - 1;
        return (
          <Fragment key={`${segment}-${index}`}>
            <ChevronRight aria-hidden size={12} />
            <span
              aria-current={last ? "page" : undefined}
              className={last ? "font-bold text-[var(--text)]" : ""}
            >
              {last ? routeLabel(pathname) : segmentLabel(segment)}
            </span>
          </Fragment>
        );
      })}
    </nav>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const dispatch = useDispatch<AppDispatch>();
  const { balance, currency, online, user, theme } = useSelector((s: RootState) => s.session);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  useEscape(() => setDrawerOpen(false), drawerOpen);
  useScrollLock(drawerOpen);
  useFocusTrap(drawerRef, drawerOpen);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const navigate = useNavigate();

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
        ?.setAttribute("content", resolved === "light" ? "#F3F6FC" : "#07090D");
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
        className="sr-only z-[70] rounded-md bg-[var(--primary)] px-3 py-2 font-bold text-[var(--brand-text)] focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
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
            aria-label="Aviator — NEON EMPIRE home"
            className="flex min-h-[var(--tap-min)] min-w-[var(--tap-min)] items-center gap-2 font-display text-[var(--text-lg)] font-extrabold tracking-tight"
          >
            <BrandLogo variant="icon" height={34} tone="auto" decorative className="sm:hidden" />
            <BrandLogo variant="horizontal" height={30} tone="auto" decorative className="hidden sm:block" />
          </button>

          <div className="flex-1" />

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
        <Breadcrumbs />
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
              onPointerEnter={() => prefetchRoute(to)}
              onFocus={() => prefetchRoute(to)}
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
                    className={`neo-nav-indicator absolute top-0 h-0.5 w-8 rounded-full bg-brand ${isActive ? "scale-x-100 opacity-100" : "scale-x-50 opacity-0"}`}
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
                <BrandBadge accent="gold">{user?.vipTier ?? "Bronze"} VIP</BrandBadge>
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
                  onPointerEnter={() => prefetchRoute(to)}
                  onFocus={() => prefetchRoute(to)}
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

            <div className="px-4 pb-2">
              <BrandDivider label="Session" />
            </div>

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
    </div>
  );
}
