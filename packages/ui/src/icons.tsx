import type { SVGProps } from "react";

/**
 * One inline SVG library for every surface. No emoji, no icon dependency, one
 * 24px grid and one stroke weight. Icons inherit colour from their context.
 */
export type IconName =
  | "home" | "games" | "wallet" | "vip" | "rewards" | "referral" | "leaderboard"
  | "profile" | "settings" | "security" | "support" | "notifications" | "search"
  | "menu" | "close" | "chevron-down" | "chevron-right" | "chevron-left" | "plus"
  | "minus" | "check" | "alert" | "info" | "lock" | "shield" | "logout" | "send"
  | "copy" | "refresh" | "filter" | "command" | "chart" | "trophy" | "gift" | "star"
  | "clock" | "bolt" | "eye" | "eye-off" | "download" | "upload" | "share" | "link"
  | "external" | "back" | "play" | "pause" | "stop" | "cashout" | "bet" | "spark"
  | "signal" | "offline" | "terminal" | "card" | "users" | "calendar" | "pin"
  | "plane" | "history" | "disc" | "target" | "heart" | "moon" | "sun" | "compass"
  | "coins" | "diamond" | "gem" | "rocket" | "gamepad" | "badge-check";

const PATHS: Record<IconName, string> = {
  home: "M3 10.5 12 3l9 7.5M5.5 9.5V21h13V9.5M9.5 21v-6h5v6",
  games: "M4 8h16v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8ZM8 8V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v3M8 13h.01M12 13h.01M16 13h.01M9 17h6",
  wallet: "M3 7.5A2.5 2.5 0 0 1 5.5 5H18a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H5.5A2.5 2.5 0 0 1 3 17.5v-10ZM3 8h15a3 3 0 0 1 3 3v2h-5a2 2 0 0 0 0 4h5M16 12h.01",
  vip: "M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5L3 8ZM8 19v2M16 19v2",
  rewards: "M20 12v9H4v-9M2 7h20v5H2V7ZM12 7v14M12 7C9.5 7 7 5.8 7 3.8 7 2.8 7.8 2 8.8 2c1.6 0 2.6 1.5 3.2 5ZM12 7c2.5 0 5-1.2 5-3.2 0-1-.8-1.8-1.8-1.8-1.6 0-2.6 1.5-3.2 5Z",
  referral: "M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M17 8h6M20 5v6M17 16h6",
  leaderboard: "M4 20h16M6 20V11h4v9M11 20V5h4v15M16 20v-7h3v7",
  profile: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2",
  settings: "M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM19.4 13a7.6 7.6 0 0 0 0-2l2-1.5-2-3.5-2.4 1a7.8 7.8 0 0 0-1.7-1L15 3H9l-.3 3a7.8 7.8 0 0 0-1.7 1l-2.4-1-2 3.5L4.6 11a7.6 7.6 0 0 0 0 2l-2 1.5 2 3.5 2.4-1a7.8 7.8 0 0 0 1.7 1L9 21h6l.3-3a7.8 7.8 0 0 0 1.7-1l2.4 1 2-3.5-2-1.5Z",
  security: "M12 3 4 6v5c0 5 3.2 8.4 8 10 4.8-1.6 8-5 8-10V6l-8-3ZM9 12l2 2 4-4",
  support: "M4 13a8 8 0 0 1 16 0M4 13v4a2 2 0 0 0 2 2h1v-6H6a2 2 0 0 0-2 2ZM20 13v4a2 2 0 0 1-2 2h-1v-6h1a2 2 0 0 1 2 2ZM8 17h8",
  notifications: "M18 9a6 6 0 0 0-12 0c0 7-3 8-3 8h18s-3-1-3-8ZM10 21h4",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM17 17l4 4",
  menu: "M4 7h16M4 12h16M4 17h16",
  close: "M6 6l12 12M18 6 6 18",
  "chevron-down": "m6 9 6 6 6-6",
  "chevron-right": "m9 6 6 6-6 6",
  "chevron-left": "m15 6-6 6 6 6",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  check: "m5 12 5 5L20 7",
  alert: "M12 3 2 20h20L12 3ZM12 9v5M12 17h.01",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v6M12 7h.01",
  lock: "M5 11h14v10H5V11ZM8 11V7a4 4 0 0 1 8 0v4M12 15v2",
  shield: "M12 3 4 6v5c0 5 3.2 8.4 8 10 4.8-1.6 8-5 8-10V6l-8-3Z",
  logout: "M10 4H5v16h5M14 8l4 4-4 4M18 12H9",
  send: "m3 11 18-8-8 18-2.5-7.5L3 11ZM10.5 13.5 21 3",
  copy: "M9 9h11v11H9V9ZM5 15H4V4h11v1",
  refresh: "M20 11a8 8 0 1 0-2 6M20 5v6h-6",
  filter: "M3 5h18l-7 8v6l-4 2v-8L3 5Z",
  command: "M9 7a3 3 0 1 0-3 3h3V7ZM15 7a3 3 0 1 1 3 3h-3V7ZM9 17a3 3 0 1 1-3-3h3v3ZM15 17a3 3 0 1 0 3-3h-3v3ZM9 10h6v4H9v-4Z",
  chart: "M4 20V4M4 20h16M7 16l4-5 3 3 5-7",
  trophy: "M7 4h10v5a5 5 0 0 1-10 0V4ZM7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3M12 14v4M9 21h6",
  gift: "M4 11h16v10H4V11ZM2 7h20v4H2V7ZM12 7v14M12 7C9.5 7 7 5.8 7 3.8 7 2.8 7.8 2 8.8 2c1.6 0 2.6 1.5 3.2 5ZM12 7c2.5 0 5-1.2 5-3.2 0-1-.8-1.8-1.8-1.8-1.6 0-2.6 1.5-3.2 5Z",
  star: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2-5.5-2.9-5.5 2.9 1-6.2L3 9.6l6.2-.9L12 3Z",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2",
  bolt: "M13 2 4 14h7l-1 8 10-12h-7l1-8Z",
  eye: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  "eye-off": "M3 3l18 18M10.6 6.2A9.6 9.6 0 0 1 12 6c6.5 0 10 6 10 6a16 16 0 0 1-3.2 3.8M6.4 8.3A16 16 0 0 0 2 12s3.5 6 10 6a9.7 9.7 0 0 0 3.4-.6M9.9 9.9a3 3 0 0 0 4.2 4.2",
  download: "M12 3v12M7 11l5 5 5-5M4 20h16",
  upload: "M12 17V5M7 9l5-5 5 5M4 20h16",
  share: "M12 16V3M8 7l4-4 4 4M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6",
  link: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2",
  external: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
  back: "M19 12H5M11 6l-6 6 6 6",
  play: "m8 5 11 7-11 7V5Z",
  pause: "M8 5v14M16 5v14",
  stop: "M6 6h12v12H6V6Z",
  cashout: "M3 7h18v12H3V7ZM3 11h18M7 15h4",
  bet: "M12 3v18M7 8h8a2.5 2.5 0 0 1 0 5H9a2.5 2.5 0 0 0 0 5h8",
  spark: "M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18",
  signal: "M4 18v2M9 14v6M14 10v10M19 5v15",
  offline: "M3 3l18 18M4 12a13 13 0 0 1 3-2M20 12a13 13 0 0 0-6-3.5M7 16a7 7 0 0 1 3-1.7M12 21h.01",
  terminal: "M4 5h16v14H4V5ZM8 10l3 2-3 2M13 14h4",
  card: "M3 6h18v12H3V6ZM3 10h18M7 14h4",
  users: "M9 12a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2 20v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M16 5.5a3.5 3.5 0 0 1 0 6.8M18 14a5 5 0 0 1 4 5v1",
  calendar: "M4 6h16v15H4V6ZM4 10h16M8 3v6M16 3v6",
  pin: "M12 21s7-6 7-11a7 7 0 1 0-14 0c0 5 7 11 7 11ZM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  plane: "m21 3-8 8M21 3l-6 18-3-7-7-3L21 3Z",
  history: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2",
  disc: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
  target: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 12h.01",
  heart: "M12 20S4 14.5 4 9.5a4.5 4.5 0 0 1 8-2.8 4.5 4.5 0 0 1 8 2.8c0 5-8 10.5-8 10.5Z",
  moon: "M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5Z",
  sun: "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10ZM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  compass: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM15 9l-2 4-4 2 2-4 4-2Z",
  coins: "M12 7a7 3 0 1 0 0-6 7 3 0 0 0 0 6ZM5 7v5c0 1.7 3.1 3 7 3s7-1.3 7-3V7M5 12v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5",
  diamond: "m6 3 12 0 4 6-10 12L2 9l4-6ZM2 9h20M9 3l3 18M15 3l-3 18",
  gem: "m7 3 10 0 4 5-9 13L3 8l4-5ZM3 8h18M9 3l-2 5 5 13M15 3l2 5-5 13",
  rocket: "M14 4c3-1 5 1 5 1s1 2 0 5l-6 6-5-5 6-7ZM9 15l-4 5M5 14l-2 1 6 6 1-2M14.5 8.5h.01",
  gamepad: "M7 8h10a5 5 0 0 1 5 5v3a3 3 0 0 1-5.5 1.7L15 15H9l-1.5 2.7A3 3 0 0 1 2 16v-3a5 5 0 0 1 5-5ZM7 11v3M5.5 12.5h3M16 12h.01M18 14h.01",
  "badge-check": "M12 2l2.4 2 3.1-.2.8 3 2.6 1.7-1 3 1 3-2.6 1.7-.8 3-3.1-.2-2.4 2-2.4-2-3.1.2-.8-3L3.1 14l1-3-1-3 2.6-1.7.8-3 3.1.2L12 2ZM9 12l2 2 4-4",
};

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "name"> {
  name: IconName;
  size?: number;
  title?: string;
}

export function Icon({ name, size = 20, title, className = "", ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
      focusable="false"
      className={`ds-icon ${className}`.trim()}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d={PATHS[name]} />
    </svg>
  );
}
