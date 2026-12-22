export type NeonTone = "cyan" | "violet" | "dual" | "gold";

/** A quiet state light for navigation, cards and live surfaces. */
export function NeonIndicator({
  active = false,
  tone = "dual",
  className = "",
}: {
  active?: boolean;
  tone?: NeonTone;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`neo-indicator neo-indicator--${tone} ${active ? "is-active" : ""} ${className}`.trim()}
    />
  );
}
