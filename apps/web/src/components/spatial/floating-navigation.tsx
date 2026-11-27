import { useEffect, useState, type CSSProperties } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { type LucideIcon, Sparkles } from "lucide-react";
import { NeonIndicator } from "./neon-indicator.js";

export interface FloatingNavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Aliases keep the indicator honest on /games/<code> routes. */
  match?: (pathname: string) => boolean;
}

export interface FloatingNavAction {
  label: string;
  to?: string;
  icon: LucideIcon;
  onClick?: () => void;
}

export interface FloatingNavigationProps {
  items: readonly FloatingNavItem[];
  quickActions?: readonly FloatingNavAction[];
  onMore?: () => void;
  className?: string;
}

/** Floating spatial dock with a moving dual-tone active indicator. */
export function FloatingNavigation({
  items,
  quickActions = [],
  onMore,
  className = "",
}: FloatingNavigationProps) {
  const { pathname } = useLocation();
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [pathname]);

  const activeIndex = items.findIndex((item) =>
    item.match ? item.match(pathname) : item.to === "/" ? pathname === "/" : pathname.startsWith(item.to),
  );
  const actions: FloatingNavAction[] = [
    ...(onMore ? [{ label: "All sections", icon: Sparkles, onClick: onMore }] : []),
    ...quickActions,
  ];

  return (
    <nav aria-label="Primary" className={`floating-nav safe-bottom ${className}`.trim()}>
      {expanded && actions.length > 0 ? (
        <div id="floating-quick-actions" className="floating-nav__quick holo-panel holo-panel--cyan holo-panel--floating">
          {actions.map(({ label, to, icon: Icon, onClick }) =>
            to ? (
              <NavLink
                key={label}
                to={to}
                className="floating-nav__quick-link"
                onClick={() => setExpanded(false)}
              >
                <Icon size={18} aria-hidden="true" />
                <span>{label}</span>
              </NavLink>
            ) : (
              <button
                key={label}
                type="button"
                className="floating-nav__quick-link"
                onClick={() => {
                  onClick?.();
                  setExpanded(false);
                }}
              >
                <Icon size={18} aria-hidden="true" />
                <span>{label}</span>
              </button>
            ),
          )}
        </div>
      ) : null}

      <div className="floating-nav__dock holo-panel holo-panel--violet holo-panel--floating">
        <span
          aria-hidden="true"
          className="floating-nav__indicator"
          style={
            {
              "--nav-index": Math.max(0, activeIndex),
              opacity: activeIndex >= 0 ? 1 : 0,
            } as CSSProperties
          }
        />
        {items.map((item) => {
          const isActive = activeIndex >= 0 && items[activeIndex]?.to === item.to;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === "/"}
              className={`floating-nav__item ${isActive ? "is-active" : ""}`.trim()}
              aria-current={isActive ? "page" : undefined}
            >
              <item.icon size={20} strokeWidth={isActive ? 2.4 : 1.8} aria-hidden="true" />
              <span>{item.label}</span>
              <NeonIndicator active={isActive} tone="dual" className="floating-nav__dot" />
            </NavLink>
          );
        })}
        <button
          type="button"
          className={`floating-nav__item floating-nav__toggle ${expanded ? "is-active" : ""}`.trim()}
          aria-expanded={expanded}
          aria-controls={expanded ? "floating-quick-actions" : undefined}
          aria-label={expanded ? "Close quick actions" : "Open quick actions"}
          onClick={() => setExpanded((open) => !open)}
        >
          <Sparkles size={20} strokeWidth={expanded ? 2.4 : 1.8} aria-hidden="true" />
          <span>More</span>
        </button>
      </div>
    </nav>
  );
}
