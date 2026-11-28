import { NavLink, useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { Fragment, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Money,
  OfflineBanner,
  Avatar,
  Icon,
  IconButton,
  Button,
  useEscape,
  useFocusTrap,
  useScrollLock,
  type IconName,
} from "@gp/ui";
import { BrandBadge, BrandDivider, BrandLogo } from "./brand/index.js";
import type { RootState, AppDispatch } from "../app/store.js";
import { connectivityChanged, themeChanged } from "../app/store.js";
import { NotificationBell } from "./notification-bell.js";
import { NotificationPanel } from "./notification-panel.js";
import { setStatusBarStyle } from "../lib/native-bridge.js";
import { logoutSession } from "../lib/logout.js";
import { prefetchRoute } from "../app/route-prefetch.js";
import { routeLabel } from "../app/environments.js";
import {
  MotionPage,
  ParallaxLayer,
  ParallaxScene,
  drawerVariants,
  overlayVariants,
  useMotionVariants,
} from "../motion/index.js";

const NAV: ReadonlyArray<{ to: string; label: string; icon: IconName }> = [
  { to: "/", label: "Home", icon: "home" },
  { to: "/crash", label: "Crash", icon: "plane" },
  { to: "/roulette", label: "Roulette", icon: "disc" },
  { to: "/wallet", label: "Wallet", icon: "wallet" },
  { to: "/history", label: "History", icon: "history" },
];

const DRAWER_LINKS: ReadonlyArray<{ to: string; label: string; icon: IconName }> = [
  { to: "/profile", label: "Profile", icon: "profile" },
  { to: "/wallet", label: "Wallet & transactions", icon: "wallet" },
  { to: "/history", label: "Bet history", icon: "history" },
  { to: "/fairness", label: "Provably fair", icon: "security" },
  { to: "/responsible-gaming", label: "Play responsibly", icon: "heart" },
  { to: "/vip", label: "VIP club", icon: "vip" },
  { to: "/referral", label: "Refer & earn", icon: "gift" },
  { to: "/leaderboard", label: "Leaderboard", icon: "trophy" },
  { to: "/progression", label: "Progression", icon: "target" },
  { to: "/slot", label: "Slot", icon: "games" },
  { to: "/support", label: "Help & support", icon: "support" },
  { to: "/settings", label: "Settings", icon: "settings" },
  { to: "/notifications", label: "Notifications", icon: "notifications" },
];

const THEME_CYCLE: Record<string, { next: "light" | "aviator" | "dark"; label: string; icon: IconName }> = {
  dark: { next: "light", label: "Light theme", icon: "sun" },
  light: { next: "aviator", label: "Aviator theme", icon: "compass" },
  aviator: { next: "dark", label: "Dark theme", icon: "moon" },
  system: { next: "dark", label: "Dark theme", icon: "moon" },
};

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
      <NavLink to="/" className="inline-flex min-h-[var(--tap-min)] items-center transition-colors hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]">
        Home
      </NavLink>
      {segments.map((segment, index) => {
        const last = index === segments.length - 1;
        return (
          <Fragment key={`${segment}-${index}`}>
            <Icon name="chevron-right" size={12} />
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
  const location = useLocation();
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

  const themeAction = THEME_CYCLE[theme] ?? THEME_CYCLE.dark!;

  return (
    <div className="relative flex h-full flex-col bg-transparent">
      <div className="app-atmosphere" aria-hidden>
        <ParallaxScene>
          <ParallaxLayer depth={0.28} className="pointer-events-none absolute inset-0">
            <span className="aurora-orb left-[-10%] top-[8%] h-64 w-64 bg-[var(--primary)]" />
          </ParallaxLayer>
          <ParallaxLayer depth={0.42} scrollDepth={0.02} className="pointer-events-none absolute inset-0">
            <span className="aurora-orb bottom-[6%] right-[-12%] h-72 w-72 bg-[var(--accent-2)]" />
          </ParallaxLayer>
        </ParallaxScene>
      </div>

      <a
        href="#main-content"
        className="sr-only z-[70] min-h-[var(--tap-min)] items-center rounded-md bg-[var(--primary)] px-3 py-2 font-bold text-[#07070D] focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:inline-flex"
      >
        Skip to content
      </a>

      <header className="safe-top glass sticky top-0 z-[var(--z-header)] border-b">
        <div className="mx-auto flex h-[var(--topbar-h)] w-full max-w-5xl items-center gap-2 px-3">
          <IconButton label="Open menu" icon="menu" variant="ghost" onClick={() => setDrawerOpen(true)} className="glass" />

          <button
            type="button"
            onClick={() => navigate("/")}
            data-cursor="home"
            aria-label="Aviator — NEON EMPIRE home"
            className="ds-focusable flex min-h-[var(--tap-min)] min-w-[var(--tap-min)] items-center gap-2 font-display text-[var(--text-lg)] font-extrabold tracking-tight"
          >
            <BrandLogo variant="icon" height={34} tone="auto" decorative className="sm:hidden" />
            <BrandLogo variant="horizontal" height={30} tone="auto" decorative className="hidden sm:block" />
          </button>

          <div className="flex-1" />

          <button
            type="button"
            onClick={() => navigate("/wallet")}
            data-cursor="wallet"
            aria-live="polite"
            className="ds-focusable glass flex h-11 items-center gap-2 rounded-[var(--radius-chip)] px-3 transition-colors hover:border-[var(--primary)]"
          >
            <Icon name="coins" size={15} className="text-[var(--warning)]" />
            <Money value={balance} currency={currency} size="sm" sign="none" />
          </button>

          <Button
            variant="success"
            size="sm"
            data-cursor="deposit"
            data-magnetic
            onClick={() => navigate("/wallet/deposit/crypto")}
            className="hidden sm:inline-flex"
          >
            Deposit
          </Button>

          <NotificationBell onOpen={() => setNotificationsOpen(true)} expanded={notificationsOpen} />
        </div>
        <OfflineBanner online={online} />
      </header>

      <main
        ref={mainRef}
        id="main-content"
        className="relative z-10 mx-auto w-full max-w-5xl flex-1 overflow-y-auto pb-[calc(var(--bottomnav-h)+env(safe-area-inset-bottom,0px)+16px)]"
      >
        <Breadcrumbs />
        <MotionPage key={location.pathname} className="min-h-full">
          {children}
        </MotionPage>
      </main>

      <nav
        aria-label="Primary"
        className="safe-bottom glass fixed inset-x-0 bottom-0 z-[var(--z-nav)] border-t shadow-lg"
      >
        <div className="mx-auto grid h-[var(--bottomnav-h)] max-w-5xl grid-cols-6">
          {NAV.map(({ to, label, icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              data-cursor="navigate"
              data-magnetic
              onPointerEnter={() => prefetchRoute(to)}
              onFocus={() => prefetchRoute(to)}
              className={({ isActive }) =>
                `ds-focusable ds-nav__item group relative flex min-h-[var(--tap-min)] flex-col items-center justify-center gap-1 text-[10px] font-bold transition-colors ${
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
                  <span className={`grid place-items-center rounded-lg px-1.5 py-0.5 transition-shadow ${isActive ? "motion-nav-active" : ""}`}>
                    <Icon name={icon} size={20} strokeWidth={isActive ? 2.4 : 1.8} />
                  </span>
                  {label}
                </>
              )}
            </NavLink>
          ))}
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            data-cursor="menu"
            className="ds-focusable ds-nav__item flex min-h-[var(--tap-min)] flex-col items-center justify-center gap-1 text-[10px] font-bold text-[var(--text-muted)] transition-colors hover:text-[var(--text)]"
          >
            <Icon name="menu" size={20} strokeWidth={1.8} />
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
              className="absolute inset-0 bg-black/65 backdrop-blur-sm"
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
              className="glass absolute inset-y-0 left-0 flex w-[86%] max-w-xs flex-col border-r shadow-lg"
            >
              <div className="safe-top flex items-center gap-3 border-b border-[var(--hairline)] p-4">
                <Avatar name={user?.username ?? "Guest"} size={46} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-display text-[var(--text-base)] font-bold">{user?.username ?? "Guest"}</p>
                  <BrandBadge accent="gold">{user?.vipTier ?? "Bronze"} VIP</BrandBadge>
                </div>
                <IconButton label="Close menu" icon="close" variant="ghost" onClick={() => setDrawerOpen(false)} />
              </div>

              <nav aria-label="More" className="flex-1 overflow-y-auto p-2">
                {DRAWER_LINKS.map(({ to, label, icon }) => (
                  <NavLink
                    key={to}
                    to={to}
                    onClick={() => setDrawerOpen(false)}
                    onPointerEnter={() => prefetchRoute(to)}
                    onFocus={() => prefetchRoute(to)}
                    data-cursor="navigate"
                    className={({ isActive }) =>
                      `ds-focusable ds-nav__item flex min-h-[var(--tap-min)] items-center gap-3 rounded-[var(--radius-input)] px-3 text-[var(--text-sm)] font-semibold transition-colors ${
                        isActive
                          ? "bg-[color-mix(in_srgb,var(--primary)_16%,transparent)] text-[var(--primary)]"
                          : "text-[var(--text)] hover:bg-[var(--surface-2)]"
                      }`
                    }
                  >
                    <Icon name={icon} size={18} className="shrink-0 text-[var(--text-muted)]" />
                    <span className="flex-1">{label}</span>
                    <Icon name="chevron-right" size={14} className="text-[color-mix(in_srgb,var(--text-muted)_60%,transparent)]" />
                  </NavLink>
                ))}
                <button
                  type="button"
                  onClick={() => dispatch(themeChanged(themeAction.next))}
                  className="ds-focusable ds-nav__item flex min-h-[var(--tap-min)] w-full items-center gap-3 rounded-[var(--radius-input)] px-3 text-[var(--text-sm)] font-semibold transition-colors hover:bg-[var(--surface-2)]"
                >
                  <Icon name={themeAction.icon} size={18} className="shrink-0 text-[var(--text-muted)]" />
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
                className="ds-focusable ds-nav__item safe-bottom flex min-h-[var(--tap-min)] items-center gap-3 border-t border-[var(--hairline)] px-4 text-[var(--text-base)] font-bold text-[var(--danger)]"
              >
                <Icon name="logout" size={18} />
                Logout
              </button>
            </motion.aside>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <NotificationPanel open={notificationsOpen} onClose={() => setNotificationsOpen(false)} />
    </div>
  );
}
