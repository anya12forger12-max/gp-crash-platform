/**
 * Shared presentation primitives for the game rooms.
 *
 * These components carry no game state. The service still owns every outcome,
 * stake and settlement; this file only gives the existing screens one surface
 * language, one card treatment and token-derived accents across all themes.
 */
import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { Card } from "@gp/ui";
import { Layers3 } from "lucide-react";

type AccentVar = `var(--${string})`;

/** Inline styles keep the shared button gradient above Tailwind's bg utilities. */
export const GAME_ACTION_STYLE: CSSProperties = {
  background: "var(--grad-brand)",
  boxShadow: "0 0 30px color-mix(in srgb, var(--pink) 30%, transparent)",
};

type ThemedStyle = CSSProperties & { "--game-accent"?: string };

function accentStyle(accent: string | undefined, style?: CSSProperties): ThemedStyle {
  return { ...(style ?? {}), "--game-accent": accent ?? "var(--cyan)" } as ThemedStyle;
}

export function GamePanel({
  accent = "var(--cyan)",
  className = "",
  style,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { accent?: string; children?: ReactNode }) {
  return (
    <Card className={`game-panel ${className}`} style={accentStyle(accent, style)} {...rest}>
      {children}
    </Card>
  );
}

export function GameNotice({
  className = "",
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { children: ReactNode }) {
  return (
    <div role="alert" className={`game-notice ${className}`} {...rest}>
      {children}
    </div>
  );
}

export function GameResultPanel({
  tone = "neutral",
  className = "",
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { tone?: "neutral" | "success" | "warning"; children: ReactNode }) {
  const toneClass = tone === "neutral" ? "" : ` game-result--${tone}`;
  return (
    <div className={`game-result${toneClass} ${className}`} {...rest}>
      {children}
    </div>
  );
}

/** Visible playing card used by blackjack and poker. Suits are game symbols, not emoji. */
export function GamePlayingCard({
  rank,
  suit,
  hidden = false,
  testId,
}: {
  rank: string;
  suit: string;
  hidden?: boolean;
  testId: string;
}) {
  if (hidden) {
    return (
      <div
        data-testid={testId}
        aria-label="face-down card"
        className="game-playing-card game-playing-card--hidden"
      >
        <Layers3 size={26} aria-hidden className="text-[var(--purple)]" />
      </div>
    );
  }
  const red = suit === "♥" || suit === "♦";
  return (
    <div
      data-testid={testId}
      className="game-playing-card"
      style={{ color: red ? "var(--card-red)" : "var(--card-ink)" }}
    >
      <span className="text-xl">{rank}</span>
      <span aria-hidden className="text-2xl">{suit}</span>
    </div>
  );
}

export const GAME_ACCENT = {
  roulette: "var(--purple)" as AccentVar,
  blackjack: "var(--cyan)" as AccentVar,
  poker: "var(--gold)" as AccentVar,
  slot: "var(--cyan)" as AccentVar,
};
