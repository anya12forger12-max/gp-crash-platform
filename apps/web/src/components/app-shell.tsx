import { NavLink, useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { Fragment, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Money, OfflineBanner, Avatar, useEscape, useFocusTrap, useScrollLock } from "@gp/ui";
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
import { prefetchRoute } from "../app/route-prefetch.js";
import { routeLabel } from "../app/environments.js";
import { SITE_NAVIGATION } from "../app/site-navigation.js";
import { MotionPage, drawerVariants, overlayVariants, useMotionVariants } from "../motion/index.js";
import { useEnvironment } from "../lib/environment/use-environment.js";
import { EnvironmentLayer } from "./environment-layer.js";
import { ART, SceneBackdrop, type Artwork } from "./visual-system.js";
import { SiteBrand } from "./site-brand.js";

/**
 * Scene artwork is now owned by the pure environment map. This helper keeps
 * the page-level backdrop in sync with the full-screen layer so a room's art
 * never contradicts its lighting identity.
 */
function routeArt(sceneId: string): Artwork {
  const key = sceneId as keyof typeof ART;
  return ART[key] ?? ART.casino;
}

const NAV = [
  { to: SITE_NAVIGATION[0].to, label: SITE_NAVIGATION[0].label, icon: Home },
  { to: "/crash", label: "Crash", icon: Plane },
  { to: SITE_NAVIGATION[1].to, label: SITE_NAVIGATION[1].label, icon: Compass },
  { to: "/wallet", label: "Wallet", icon: WalletIcon },
  { to: "/history", label: "History", icon: History },
] as const;

const DRAWER_GROUPS = [
  {
    title: "Intelligence",
    links: [
      { to: "/command", label: "Command center", icon: Sparkles },
      { to: SITE_NAVIGATION[1].to, label: SITE_NAVIGATION[1].label, icon: Compass },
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
      { to: "/progression", label: "Progression", icon: Trophy },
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
      { to: SITE_NAVIGATION[2].to, label: SITE_NAVIGATION[2].label, icon: Crown },
      { to: SITE_NAVIGATION[3].to, label: SITE_NAVIGATION[3].label, icon: Gift },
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

/** Breadcrumbs animate with the route stage and never gate interaction. */
function Breadcrumbs() {
  const { pathname } = useLocation();
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb" className="neo-breadcrumb relative z-10 mb-3 flex flex-wrap items-center gap-1 text-[var(--text-xs)] text-[var(--text-muted)]">
      <NavLink to="/" className="inline-flex min-h-[var(--tap-min)] items-center transition-colors hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]">
        Home
      </NavLink>
      {segments.map((segment, index) => {
        const last = index === segments.length - 1;
        return (
          <Fragment key={`${segment}-${index}`}>
            <ChevronRight size={12} aria-hidden />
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
  const navigationType = useNavigationType();
  const mainRef = useRef<HTMLElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const backdropVariants = useMotionVariants(overlayVariants);
  const drawerMotion = useMotionVariants(drawerVariants);

  // Route changes must dismiss transient chrome. Browser Back or programmatic
  // navigation that does not hit an in-panel link would otherwise leave the
  // modal overlay, focus trap, and scroll lock active over the new route.
  useEffect(() => {
    setDrawerOpen(false);
    setNotificationsOpen(false);
    setCommandOpen(false);
  }, [location.pathname]);

  // Scroll restoration belongs to the shell, not the route: a persistent
  // scroll container lets page transitions run without losing back/forward
  // position. New navigations start at the top; POP restores the saved point.
  useEffect(() => {
    const path = location.pathname;
    const main = mainRef.current;
    const positions = scrollPositions.current;
    if (!main) return;
    const saved = positions.get(path);
    main.scrollTop = navigationType === "POP" && saved !== undefined ? saved : 0;
    return () => {
      positions.set(path, main.scrollTop);
    };
  }, [location.pathname, navigationType]);

  const environment = useEnvironment(
    location.pathname,
    drawerOpen || notificationsOpen || commandOpen,
  );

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
        ?.setAttribute("content", resolved === "light" ? "#F5F7FB" : resolved === "aviator" ? "#07162D" : "#07090D");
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
      <EnvironmentLayer
        identity={environment.identity}
        quality={environment.quality}
        paused={environment.paused}
        visible={environment.visible}
      />

      <a
        href="#main-content"
        className="sr-only z-[70] min-h-[var(--tap-min)] items-center rounded-md bg-[var(--cyan)] px-3 py-2 font-bold text-[#04141a] focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:inline-flex"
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
              aria-label="NeonVegas home"
              onClick={() => navigate("/")}
              className="flex shrink-0 items-center rounded-lg"
            >
              <SiteBrand />
            </button>

            <nav aria-label="Site sections" className="hidden items-center gap-1 xl:flex">
              {SITE_NAVIGATION.map(({ to, label }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={to === "/"}
                  className={({ isActive }) =>
                    `rounded-full px-2.5 py-2 text-xs font-bold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] ${
                      isActive ? "text-[var(--cyan)]" : "text-[var(--text-muted)] hover:text-[var(--text)]"
                    }`
                  }
                >
                  {label}
                </NavLink>
              ))}
            </nav>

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
        ref={mainRef}
        id="main-content"
        className="relative z-10 mx-auto w-full max-w-6xl flex-1 overflow-y-auto pb-[calc(var(--bottomnav-h)+env(safe-area-inset-bottom,0px)+20px)]"
      >
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-72 overflow-hidden opacity-25">
          <SceneBackdrop artwork={routeArt(environment.identity.artKey)} scrim="strong" />
        </div>
        <Breadcrumbs />
        <MotionPage key={location.pathname} className="min-h-full">
          {children}
        </MotionPage>
      </main>

      <nav aria-label="Primary" className="safe-bottom fixed inset-x-0 bottom-0 z-[var(--z-nav)] px-2 pb-2">
        <div className="glass-float mx-auto grid h-[var(--bottomnav-h)] max-w-2xl grid-cols-6 rounded-[var(--radius-lg)]">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              data-cursor="navigate"
              onPointerEnter={() => prefetchRoute(to)}
              onFocus={() => prefetchRoute(to)}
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

      <AnimatePresence>
        {drawerOpen ? (
          <motion.div
            className="fixed inset-0 z-[var(--z-overlay)]"
            variants={backdropVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <motion.button
              type="button"
              aria-label="Close menu"
              onClick={() => setDrawerOpen(false)}
              className="absolute inset-0 bg-[color-mix(in_srgb,var(--bg)_82%,transparent)] backdrop-blur-sm"
            />
            <motion.aside
              ref={drawerRef}
              role="dialog"
              aria-modal="true"
              aria-label="Navigation menu"
              variants={drawerMotion}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="glass absolute inset-y-0 left-0 flex w-[88%] max-w-sm flex-col border-r shadow-lg"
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
            </motion.aside>
          </motion.div>
        ) : null}
      </AnimatePresence>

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
