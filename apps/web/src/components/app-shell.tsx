import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { useEffect, useRef, useState } from "react";
import { Money, OfflineBanner, Avatar, useEscape, useFocusTrap, useScrollLock } from "@gp/ui";
import {
  Home,
  Dice5,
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
  X,
  BadgeCheck,
} from "lucide-react";
import type { RootState, AppDispatch } from "../app/store.js";
import { connectivityChanged, themeChanged } from "../app/store.js";
import { NotificationBell } from "./notification-bell.js";
import { NotificationPanel } from "./notification-panel.js";
import { CommandPalette } from "./command-palette.js";
import { exitApp, onBackButton, setStatusBarStyle } from "../lib/native-bridge.js";
import { DOUBLE_BACK_WINDOW_MS, resolveBackAction } from "../lib/back-button.js";
import { logoutSession } from "../lib/logout.js";
import { ART, SceneBackdrop, type Artwork } from "./visual-system.js";

/** Each area gets its own environment; artwork never repeats across game rooms. */
function routeArt(path: string): Artwork {
  if (path.startsWith("/crash")) return ART.crash;
  if (path.startsWith("/roulette")) return ART.roulette;
  if (path.startsWith("/blackjack")) return ART.blackjack;
  if (path.startsWith("/poker")) return ART.poker;
  if (path.startsWith("/slot")) return ART.slot;
  if (["/vip", "/rewards", "/promotions", "/leaderboard"].some((p) => path.startsWith(p))) return ART.vip;
  if (path === "/") return ART.casino;
  if (["/discover", "/favorites", "/personalization", "/wallet", "/history", "/command"].some((p) => path.startsWith(p))) return ART.casino;
  return ART.hero;
}

const NAV = [
  { to: "/", label: "Home", icon: Home },
  { to: "/crash", label: "Crash", icon: Plane },
  { to: "/discover", label: "Discover", icon: Compass },
  { to: "/wallet", label: "Wallet", icon: WalletIcon },
  { to: "/history", label: "History", icon: History },
] as const;

const DRAWER_GROUPS = [
  {
    title: "Intelligence",
    links: [
      { to: "/command", label: "Command center", icon: Sparkles },
      { to: "/discover", label: "Discover games", icon: Compass },
      { to: "/favorites", label: "Favorites", icon: Heart },
      { to: "/personalization", label: "Personalization (local preview)", icon: Settings },
    ],
  },
  {
    title: "Play",
    links: [
      { to: "/crash", label: "Crash", icon: Plane },
      { to: "/roulette", label: "Roulette", icon: Disc },
      { to: "/blackjack", label: "Blackjack", icon: BadgeCheck },
      { to: "/poker", label: "Poker", icon: Crown },
      { to: "/slot", label: "Slot", icon: Coins },
      { to: "/leaderboard", label: "Leaderboard", icon: Trophy },
    ],
  },
  {
    title: "Account",
    links: [
      { to: "/profile", label: "Profile", icon: UserIcon },
      { to: "/wallet", label: "Wallet & transactions", icon: WalletIcon },
      { to: "/history", label: "Bet history", icon: History },
      { to: "/rewards", label: "Rewards", icon: Gift },
      { to: "/promotions", label: "Promotions", icon: Trophy },
      { to: "/vip", label: "VIP club", icon: Crown },
      { to: "/referral", label: "Refer & earn", icon: Gift },
      { to: "/notifications", label: "Notifications", icon: Bell },
      { to: "/settings", label: "Settings", icon: Settings },
    ],
  },
  {
    title: "Trust",
    links: [
      { to: "/fairness", label: "Provably fair", icon: ShieldCheck },
      { to: "/responsible-gaming", label: "Play responsibly", icon: Heart },
      { to: "/support", label: "Help & support", icon: LifeBuoy },
    ],
  },
] as const;

const THEME_CYCLE = {
  dark: { next: "light", label: "Light theme", icon: Sun },
  light: { next: "aviator", label: "Cockpit theme", icon: Compass },
  aviator: { next: "dark", label: "Dark theme", icon: Moon },
  system: { next: "dark", label: "Dark theme", icon: Moon },
} as const;

export function AppShell({ children }: { children: React.ReactNode }) {
  const dispatch = useDispatch<AppDispatch>();
  const { balance, currency, online, user, theme } = useSelector((s: RootState) => s.session);
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  useEscape(() => setDrawerOpen(false), drawerOpen);
  useScrollLock(drawerOpen);
  useFocusTrap(drawerRef, drawerOpen);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [exitPrompt, setExitPrompt] = useState(false);
  const lastHomeBackRef = useRef(0);
  const exitPromptTimerRef = useRef<number | null>(null);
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

  // Android hardware back: topmost sheet, then history, then a confirmed exit.
  useEffect(() => {
    let cancelled = false;
    let remove: (() => void) | undefined;
    void onBackButton(() => {
      const historyIndex = (window.history.state as { idx?: number } | null)?.idx ?? 0;
      const { action, lastHomePressAt } = resolveBackAction(
        {
          commandOpen,
          notificationsOpen,
          drawerOpen,
          path: location.pathname,
          historyIndex,
        },
        Date.now(),
        lastHomeBackRef.current,
      );
      lastHomeBackRef.current = lastHomePressAt;

      switch (action) {
        case "close-command":
          setCommandOpen(false);
          break;
        case "close-notifications":
          setNotificationsOpen(false);
          break;
        case "close-drawer":
          setDrawerOpen(false);
          break;
        case "back":
          navigate(-1);
          break;
        case "home":
          navigate("/", { replace: true });
          break;
        case "exit-confirm":
          setExitPrompt(true);
          if (exitPromptTimerRef.current !== null) window.clearTimeout(exitPromptTimerRef.current);
          exitPromptTimerRef.current = window.setTimeout(() => {
            setExitPrompt(false);
            lastHomeBackRef.current = 0;
            exitPromptTimerRef.current = null;
          }, DOUBLE_BACK_WINDOW_MS);
          break;
        case "exit":
          setExitPrompt(false);
          void exitApp();
          break;
      }
    }).then((unregister) => {
      // The listener can resolve after a route change; never leak it.
      if (cancelled) unregister();
      else remove = unregister;
    });
    return () => {
      cancelled = true;
      remove?.();
      if (exitPromptTimerRef.current !== null) window.clearTimeout(exitPromptTimerRef.current);
    };
  }, [commandOpen, notificationsOpen, drawerOpen, location.pathname, navigate]);

  useEffect(() => {
    setExitPrompt(false);
    lastHomeBackRef.current = 0;
  }, [location.pathname]);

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
        ?.setAttribute("content", resolved === "light" ? "#F3F6FC" : resolved === "aviator" ? "#07162D" : "#07090D");
      void setStatusBarStyle(resolved === "light" ? "dark" : "light");
    };
    apply();
    if (theme === "system") media.addEventListener("change", apply);
    return () => {
      if (theme === "system") media.removeEventListener("change", apply);
    };
  }, [theme]);

  const themeAction = THEME_CYCLE[theme];
  const username = user?.username ?? "Guest";

  return (
    <div className="relative flex h-full flex-col bg-transparent">
      <div className="app-atmosphere" aria-hidden>
        <span className="aurora-orb left-[-10%] top-[8%] h-64 w-64 bg-[var(--blue)]" />
        <span className="aurora-orb bottom-[6%] right-[-12%] h-72 w-72 bg-[var(--purple)]" />
      </div>

      <a
        href="#main-content"
        className="sr-only z-[70] rounded-md bg-[var(--cyan)] px-3 py-2 font-bold text-[#04141a] focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>

      <header className="safe-top sticky top-0 z-[var(--z-header)] px-2 pt-2 sm:px-4">
        <div className="glass-float mx-auto w-full max-w-6xl overflow-hidden rounded-[var(--radius-lg)]">
          <div className="flex h-[var(--topbar-h)] items-center gap-2 px-2 sm:gap-3 sm:px-3">
            <button
              type="button"
              aria-label="Open menu"
              onClick={() => setDrawerOpen(true)}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-[var(--radius-input)] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
            >
              <MenuIcon size={21} />
            </button>

            <button
              type="button"
              onClick={() => navigate("/")}
              className="flex shrink-0 items-center gap-2 font-display text-[var(--text-base)] font-bold tracking-tight text-[var(--text)]"
            >
              <span aria-hidden className="grid h-9 w-9 place-items-center rounded-xl bg-[var(--grad-brand)] text-white shadow-glow">
                <Dice5 size={18} strokeWidth={2.2} />
              </span>
              <span className="hidden sm:inline">Neon<span className="text-[var(--gold)]">Vegas</span></span>
            </button>

            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              aria-label="Open command bar"
              aria-keyshortcuts="Control+K Meta+K"
              className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-chip)] border border-[var(--hairline)] bg-[color-mix(in_srgb,var(--surface-2)_65%,transparent)] px-3 text-left text-[var(--text-muted)] transition-colors hover:border-[var(--cyan)] sm:max-w-sm"
            >
              <Search size={16} className="shrink-0" aria-hidden />
              <span className="truncate text-[var(--text-sm)]">Search or run a command…</span>
              <kbd className="ml-auto hidden shrink-0 rounded border border-[var(--hairline)] px-1.5 py-0.5 text-[10px] font-bold sm:block">⌘K</kbd>
            </button>

            <div className="hidden flex-1 lg:block" />

            <button
              type="button"
              onClick={() => navigate("/wallet")}
              aria-label="Open wallet"
              aria-live="polite"
              className="hidden h-11 shrink-0 items-center gap-2 rounded-[var(--radius-chip)] border border-[var(--hairline)] bg-[var(--surface-2)] px-3 transition-colors hover:border-[var(--gold)] sm:flex"
            >
              <Coins size={15} className="text-[var(--gold)]" />
              <Money value={balance} currency={currency} size="sm" sign="none" />
            </button>

            <button
              type="button"
              onClick={() => navigate("/wallet/deposit/crypto")}
              className="hidden h-11 shrink-0 rounded-[var(--radius-chip)] bg-[var(--grad-gold)] px-4 font-display text-[var(--text-sm)] font-bold text-[#241a06] transition-transform duration-press hover:-translate-y-0.5 active:translate-y-0 xl:block"
            >
              Add credits
            </button>

            <NotificationBell onOpen={() => setNotificationsOpen(true)} expanded={notificationsOpen} />

            <button
              type="button"
              onClick={() => navigate("/profile")}
              aria-label="Open profile"
              className="shrink-0 rounded-full transition-transform duration-press hover:scale-105"
            >
              <Avatar name={username} size={38} />
            </button>
          </div>
          <OfflineBanner online={online} />
        </div>
      </header>

      <main
        id="main-content"
        key={location.pathname}
        className="page-enter relative z-10 mx-auto w-full max-w-6xl flex-1 overflow-y-auto pb-[calc(var(--bottomnav-h)+env(safe-area-inset-bottom,0px)+20px)]"
      >
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-72 overflow-hidden opacity-25">
          <SceneBackdrop artwork={routeArt(location.pathname)} scrim="strong" />
        </div>
        {children}
      </main>

      <nav aria-label="Primary" className="safe-bottom fixed inset-x-0 bottom-0 z-[var(--z-nav)] px-2 pb-2">
        <div className="glass-float mx-auto grid h-[var(--bottomnav-h)] max-w-2xl grid-cols-6 rounded-[var(--radius-lg)]">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) =>
                `group relative flex min-h-[var(--tap-min)] flex-col items-center justify-center gap-1 rounded-[var(--radius-lg)] text-[10px] font-bold transition-colors ${
                  isActive ? "text-[var(--cyan)]" : "text-[var(--text-muted)] hover:text-[var(--text)]"
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    aria-hidden
                    className={`absolute inset-x-3 top-0 h-0.5 rounded-full bg-[var(--cyan)] shadow-[0_0_10px_var(--cyan)] transition-opacity ${isActive ? "opacity-100" : "opacity-0"}`}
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
            className="absolute inset-0 animate-fade-in bg-[color-mix(in_srgb,var(--bg)_82%,transparent)] backdrop-blur-sm"
          />
          <aside
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            className="glass absolute inset-y-0 left-0 flex w-[88%] max-w-sm animate-drawer-in flex-col border-r shadow-lg"
          >
            <div className="safe-top flex items-center gap-3 border-b border-[var(--hairline)] p-4">
              <Avatar name={username} size={46} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-display text-[var(--text-base)] font-bold text-[var(--text)]">{username}</p>
                <p className="text-[var(--text-xs)] text-[var(--gold)]">{user?.vipTier ?? "Bronze"} VIP</p>
              </div>
              <button
                type="button"
                aria-label="Close menu"
                onClick={() => setDrawerOpen(false)}
                className="grid h-10 w-10 place-items-center rounded-[var(--radius-input)] border border-[var(--hairline)] text-[var(--text-muted)] transition-colors hover:text-[var(--text)]"
              >
                <X size={18} />
              </button>
            </div>

            <nav aria-label="More" className="flex-1 overflow-y-auto px-3 py-4">
              {DRAWER_GROUPS.map((group) => (
                <div key={group.title} className="mb-5">
                  <p className="eyebrow mb-2 px-3">{group.title}</p>
                  <div className="space-y-0.5">
                    {group.links.map(({ to, label, icon: Icon }) => (
                      <NavLink
                        key={to}
                        to={to}
                        onClick={() => setDrawerOpen(false)}
                        className={({ isActive }) =>
                          `flex min-h-[var(--tap-min)] items-center gap-3 rounded-[var(--radius-input)] px-3 text-[var(--text-sm)] font-semibold transition-colors ${
                            isActive
                              ? "bg-[color-mix(in_srgb,var(--cyan)_14%,transparent)] text-[var(--cyan)]"
                              : "text-[var(--text)] hover:bg-[var(--surface-2)]"
                          }`
                        }
                      >
                        <Icon size={18} className="shrink-0 text-[var(--text-muted)]" />
                        <span className="flex-1">{label}</span>
                        <ChevronRight size={14} className="text-[var(--text-muted)] opacity-60" />
                      </NavLink>
                    ))}
                  </div>
                </div>
              ))}
              <button
                type="button"
                onClick={() => dispatch(themeChanged(themeAction.next))}
                className="flex min-h-[var(--tap-min)] w-full items-center gap-3 rounded-[var(--radius-input)] px-3 text-[var(--text-sm)] font-semibold text-[var(--text)] transition-colors hover:bg-[var(--surface-2)]"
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

      {exitPrompt ? (
        <div
          role="status"
          className="glass-float fixed inset-x-0 bottom-[calc(var(--bottomnav-h)+env(safe-area-inset-bottom,0px)+16px)] z-[var(--z-toast)] mx-auto w-fit max-w-[calc(100%-2rem)] px-4 py-3 text-center text-[var(--text-sm)] font-semibold text-[var(--text)]"
        >
          Press back again to exit NeonVegas
        </div>
      ) : null}
    </div>
  );
}
