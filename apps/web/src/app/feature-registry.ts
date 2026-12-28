/**
 * Single source of truth for every navigable feature in the web app.
 *
 * The registry exists so the three access layers stay in sync:
 * - the sidebar (drawer) renders its groups from here,
 * - the dashboard renders one card per entry,
 * - the command palette (global search) can be extended from here.
 *
 * Every route here is a real route in apps/web/src/app/router.tsx, or a
 * variant of one (for example /favorites renders the discover screen in
 * favorites-only mode). Nothing is invented: an entry only exists when
 * its route exists.
 */
import {
  Bell,
  BookOpen,
  Compass,
  Crown,
  FileText,
  Gift,
  Handshake,
  Heart,
  History,
  Info,
  LayoutDashboard,
  LifeBuoy,
  Plane,
  Scale,
  ScrollText,
  Settings,
  ShieldCheck,
  Star,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trophy,
  User,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";

export interface FeatureEntry {
  /** Stable id used by the command registry and tests. */
  id: string;
  label: string;
  description: string;
  /** Category id; categories drive the sidebar grouping. */
  category: string;
  /** Real route in the router. */
  route: string;
  icon: LucideIcon;
  /** Extra words for search scoring. */
  keywords: string[];
}

const entry = (
  id: string,
  label: string,
  description: string,
  category: string,
  route: string,
  icon: LucideIcon,
  keywords: string[],
): FeatureEntry => ({ id, label, description, category, route, icon, keywords });

export const FEATURE_REGISTRY: readonly FeatureEntry[] = [
  // Overview
  entry(
    "dashboard",
    "Main dashboard",
    "Your platform overview: account data, recent activity and every feature shortcut.",
    "Overview",
    "/dashboard",
    LayoutDashboard,
    ["overview", "hub", "home", "command"],
  ),
  entry(
    "command-center",
    "Command center",
    "The personal command dashboard with live account data.",
    "Overview",
    "/command",
    Sparkles,
    ["command", "dashboard", "center", "overview"],
  ),
  // Games
  entry(
    "discover",
    "Games floor",
    "Search, filter and recommend the available games.",
    "Games",
    "/discover",
    Compass,
    ["games", "floor", "browse", "library", "discover"],
  ),
  entry(
    "crash",
    "Crash",
    "The neon crash game.",
    "Games",
    "/crash",
    Plane,
    ["crash", "plane", "multiplier", "aviator"],
  ),
  entry(
    "roulette",
    "Roulette",
    "The roulette table.",
    "Games",
    "/roulette",
    Trophy,
    ["roulette", "wheel", "table", "casino"],
  ),
  entry(
    "blackjack",
    "Blackjack",
    "The blackjack lounge.",
    "Games",
    "/blackjack",
    Target,
    ["blackjack", "cards", "21"],
  ),
  entry(
    "poker",
    "Poker",
    "The poker table.",
    "Games",
    "/poker",
    Users,
    ["poker", "holdem", "table", "cards"],
  ),
  entry(
    "slot",
    "Slots",
    "The slot machines.",
    "Games",
    "/slot",
    Gift,
    ["slot", "slots", "reels", "machines"],
  ),
  entry(
    "favorites",
    "Favorites",
    "Your starred games.",
    "Games",
    "/favorites",
    Star,
    ["favorites", "starred", "saved"],
  ),
  entry(
    "leaderboard",
    "Leaderboard",
    "Daily and weekly leaderboards.",
    "Games",
    "/leaderboard",
    Trophy,
    ["leaderboard", "ranking", "top players"],
  ),
  // Account
  entry(
    "profile",
    "Profile",
    "Your player profile and editable identity fields.",
    "Account",
    "/profile",
    User,
    ["profile", "account", "identity", "avatar"],
  ),
  entry(
    "wallet",
    "Wallet",
    "Demo credit balance and transactions.",
    "Account",
    "/wallet",
    Wallet,
    ["wallet", "balance", "credits", "transactions"],
  ),
  entry(
    "history",
    "Bet history",
    "Bet history and per-bet detail.",
    "Account",
    "/history",
    History,
    ["history", "bets", "activity", "records"],
  ),
  entry(
    "notifications",
    "Notifications",
    "In-app notifications.",
    "Account",
    "/notifications",
    Bell,
    ["notifications", "alerts", "inbox", "messages"],
  ),
  entry(
    "settings",
    "Settings",
    "Theme, motion and account settings.",
    "Account",
    "/settings",
    Settings,
    ["settings", "preferences", "theme", "security"],
  ),
  entry(
    "vip",
    "VIP lounge",
    "VIP lounge: tier, progress and rakeback.",
    "Account",
    "/vip",
    Crown,
    ["vip", "tier", "lounge", "rakeback"],
  ),
  entry(
    "rewards",
    "Rewards",
    "Rewards view: milestones and progress.",
    "Account",
    "/rewards",
    Gift,
    ["rewards", "milestones", "loyalty"],
  ),
  entry(
    "promotions",
    "Promotions",
    "Promotions catalogue and your claims.",
    "Account",
    "/promotions",
    Trophy,
    ["promotions", "offers", "deals", "campaigns"],
  ),
  entry(
    "referral",
    "Referral",
    "Referral code, tiers and commission.",
    "Account",
    "/referral",
    Handshake,
    ["referral", "invite", "commission", "code"],
  ),
  entry(
    "progression",
    "Progression",
    "Reward catalogue, mission progress and claims.",
    "Account",
    "/progression",
    Target,
    ["progression", "missions", "catalogue", "achievements"],
  ),
  entry(
    "personalization",
    "Personalization",
    "Local preview of appearance and content choices.",
    "Account",
    "/personalization",
    SlidersHorizontal,
    ["personalization", "appearance", "content", "preview"],
  ),
  // Trust
  entry(
    "fairness",
    "Provably fair",
    "Provably fair disclosure and verification.",
    "Trust",
    "/fairness",
    ShieldCheck,
    ["fairness", "provably", "verify", "seeds", "hash"],
  ),
  entry(
    "responsible-gaming",
    "Play responsibly",
    "Play responsibly: limits, exclusions and attestation.",
    "Trust",
    "/responsible-gaming",
    Heart,
    ["responsible", "limits", "exclusion", "safety", "attestation"],
  ),
  entry(
    "support",
    "Help & support",
    "Help and support (FAQ).",
    "Trust",
    "/support",
    LifeBuoy,
    ["support", "help", "faq", "tickets"],
  ),
  // Info (legal)
  entry(
    "legal-terms",
    "Terms of service",
    "Terms of service.",
    "Info",
    "/legal/terms",
    FileText,
    ["terms", "legal", "tos"],
  ),
  entry(
    "legal-privacy",
    "Privacy policy",
    "Privacy policy.",
    "Info",
    "/legal/privacy",
    BookOpen,
    ["privacy", "legal", "policy"],
  ),
  entry(
    "legal-disclaimer",
    "Legal disclaimer",
    "Legal disclaimer.",
    "Info",
    "/legal/disclaimer",
    ScrollText,
    ["disclaimer", "legal"],
  ),
  entry(
    "legal-intellectual-property",
    "Intellectual property policy",
    "Intellectual property policy.",
    "Info",
    "/legal/intellectual-property",
    Info,
    ["ip", "intellectual", "legal"],
  ),
  entry(
    "legal-age-verification",
    "Age verification policy",
    "Age verification policy.",
    "Info",
    "/legal/age-verification",
    Info,
    ["age", "legal", "policy"],
  ),
  entry(
    "legal-refunds",
    "Refund and cancellation policy",
    "Refund and cancellation policy.",
    "Info",
    "/legal/refunds",
    Scale,
    ["refunds", "cancellation", "legal"],
  ),
  // Auth
  entry(
    "login",
    "Sign in",
    "Sign in to the platform.",
    "Auth",
    "/login",
    User,
    ["login", "sign in", "auth"],
  ),
  entry(
    "register",
    "Create account",
    "Create an account.",
    "Auth",
    "/register",
    Users,
    ["register", "create account", "signup"],
  ),
  entry(
    "forgot",
    "Forgot password",
    "Recover access with a password reset.",
    "Auth",
    "/forgot",
    Info,
    ["forgot", "password", "reset"],
  ),
];

/** Sidebar groups: ordered, each with the features that belong to it. */
export const SIDEBAR_GROUPS: readonly { title: string; features: readonly FeatureEntry[] }[] = [
  { title: "Overview", features: FEATURE_REGISTRY.filter((f) => f.category === "Overview") },
  { title: "Games", features: FEATURE_REGISTRY.filter((f) => f.category === "Games") },
  { title: "Account", features: FEATURE_REGISTRY.filter((f) => f.category === "Account") },
  { title: "Trust", features: FEATURE_REGISTRY.filter((f) => f.category === "Trust") },
  { title: "Info", features: FEATURE_REGISTRY.filter((f) => f.category === "Info") },
];

/** Find one entry by id. */
export function featureById(id: string): FeatureEntry | undefined {
  return FEATURE_REGISTRY.find((f) => f.id === id);
}

/** Filter entries by category id. */
export function featuresByCategory(category: string): readonly FeatureEntry[] {
  return FEATURE_REGISTRY.filter((f) => f.category === category);
}

/** Search entries by free text against label, description and keywords. */
export function searchFeatures(query: string, limit = 20): FeatureEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return FEATURE_REGISTRY.map((f) => {
    const haystack = `${f.label} ${f.description} ${f.keywords.join(" ")}`.toLowerCase();
    if (haystack.includes(needle)) return { f, score: 1000 };
    // All typed words must appear somewhere in the searchable text.
    const words = needle.split(/\s+/).filter(Boolean);
    const matched = words.filter((word) => haystack.includes(word)).length;
    return matched === words.length ? { f, score: 200 + matched } : { f, score: 0 };
  })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.f.label.localeCompare(b.f.label))
    .slice(0, limit)
    .map(({ f }) => f);
}
