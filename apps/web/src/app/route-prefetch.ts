/**
 * Intent-only chunk warming. The specifiers here are already used by the lazy
 * routes in `router.tsx` and are listed in `vite.config.ts` reservedStrings;
 * adding a new one requires updating that list so the obfuscator cannot encode
 * it into a dead runtime import.
 */
const LOADERS: Record<string, () => Promise<unknown>> = {
  "/wallet": () => import("../features/wallet/wallet-screen.js"),
  "/history": () => import("../features/history/history-screen.js"),
  "/profile": () => import("../features/profile/profile-screen.js"),
  "/vip": () => import("../features/vip/vip-screen.js"),
  "/leaderboard": () => import("../features/leaderboard/leaderboard-screen.js"),
  "/roulette": () => import("../features/roulette/roulette-screen.js"),
  "/blackjack": () => import("../features/blackjack/blackjack-screen.js"),
  "/poker": () => import("../features/poker/poker-screen.js"),
  "/slot": () => import("../features/slot/slot-screen.js"),
};

const warmed = new Set<string>();

export function prefetchRoute(path: string): void {
  const loader = LOADERS[path];
  if (!loader || warmed.has(path)) return;
  warmed.add(path);
  void loader().catch(() => {
    warmed.delete(path);
  });
}
