import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "./button.js";
import { Icon, type IconName } from "./icons.js";
import { useListNavigation } from "./interactions.js";

export { Tabs } from "./interactive.js";

export interface RenderLinkProps {
  className: string;
  children: ReactNode;
  "aria-current"?: "page";
  onClick?: () => void;
}

export interface NavItemProps {
  to?: string;
  href?: string;
  icon?: IconName;
  label: string;
  active?: boolean;
  badge?: ReactNode;
  onClick?: () => void;
  children?: ReactNode;
  /** Route integration without a react-router dependency in @gp/ui. */
  renderLink?: (props: RenderLinkProps) => ReactNode;
}

export function NavItem({
  to,
  href,
  icon,
  label,
  active = false,
  badge,
  onClick,
  children,
  renderLink,
}: NavItemProps) {
  const className = [
    "ds-nav__item ds-focusable min-w-0",
    active ? "ds-nav__item--active" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const content = (
    <>
      {icon ? <Icon name={icon} aria-hidden /> : null}
      <span className="ds-nav__item__label min-w-0 truncate">{label}</span>
      {badge != null ? <span className="brand-badge shrink-0">{badge}</span> : null}
      {children}
    </>
  );
  const current = active ? ("page" as const) : undefined;

  if (to && renderLink) {
    return renderLink({ className, children: content, "aria-current": current, onClick });
  }
  if (href || to) {
    return (
      <a href={href ?? to} onClick={onClick} className={className} aria-current={current}>
        {content}
      </a>
    );
  }
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={className} aria-current={current}>
        {content}
      </button>
    );
  }
  return (
    <span className={className} aria-current={current}>
      {content}
    </span>
  );
}

export interface NavListItem extends NavItemProps {
  id?: string;
}

function navControls(root: HTMLElement | null): HTMLElement[] {
  return Array.from(root?.querySelectorAll<HTMLElement>("[data-ds-nav-control]") ?? []).map(
    (item) => item.querySelector<HTMLElement>("a,button") ?? item,
  );
}

export interface NavListProps {
  items: NavListItem[];
  orientation?: "horizontal" | "vertical";
  label: string;
}

export function NavList({ items, orientation = "horizontal", label }: NavListProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const shouldFocus = useRef(false);
  const [active, setActive] = useState(() => Math.max(0, items.findIndex((item) => item.active)));

  useEffect(() => {
    setActive((previous) => Math.min(previous, Math.max(0, items.length - 1)));
  }, [items.length]);

  /* Links stay in the normal Tab order; arrow keys are an additive shortcut. */

  useEffect(() => {
    if (!shouldFocus.current) return;
    navControls(listRef.current)[active]?.focus({ preventScroll: true });
    shouldFocus.current = false;
  }, [active, items.length]);

  const navigate = useListNavigation(items.length, active, (index) => {
    shouldFocus.current = true;
    setActive(index);
  }, orientation);

  return (
    <ul
      ref={listRef}
      aria-label={label}
      className={`ds-nav ${orientation === "vertical" ? "flex-col" : "flex-wrap"}`}
      onKeyDown={navigate}
      onFocus={(event) => {
        // Tab moves focus directly to any link. Keep `active` (the index arrow
        // keys step from) aligned with the focused control; otherwise tabbing
        // to the third link and pressing ArrowDown jumps to the second one.
        const index = navControls(listRef.current).indexOf(event.target as HTMLElement);
        if (index >= 0) setActive(index);
      }}
    >
      {items.map((item, index) => (
        <li
          key={item.id ?? `${item.label}-${index}`}
          data-ds-nav-control=""
          className="flex min-w-0"
        >
          <NavItem {...item} />
        </li>
      ))}
    </ul>
  );
}

export interface SidebarProps {
  brand?: ReactNode;
  items: NavListItem[];
  footer?: ReactNode;
  collapsed?: boolean;
  onToggle?: () => void;
}

export function Sidebar({ brand, items, footer, collapsed = false, onToggle }: SidebarProps) {
  return (
    <nav
      aria-label="Sidebar"
      className={[
        "flex h-full min-h-0 flex-col gap-[var(--space-4)] border-r border-[var(--border-glass)] p-[var(--space-3)]",
        collapsed ? "w-[var(--control-h-lg)]" : "w-[var(--nav-rail-w)]",
        /* Keep labels in the accessibility tree when the rail is collapsed. */
        collapsed ? "[&_.ds-nav__item__label]:sr-only" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="flex min-w-0 items-center justify-between gap-[var(--space-2)]">
        {brand ? <div className="min-w-0 flex-1">{brand}</div> : null}
        {onToggle ? (
          <Button
            variant="ghost"
            iconOnly
            leftIcon={collapsed ? "chevron-right" : "chevron-left"}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={onToggle}
          />
        ) : null}
      </div>
      <NavList items={items} orientation="vertical" label="Sidebar links" />
      {footer ? <div className="mt-auto min-w-0">{footer}</div> : null}
    </nav>
  );
}

export interface TopNavProps {
  brand?: ReactNode;
  items: NavListItem[];
  actions?: ReactNode;
}

export function TopNav({ brand, items, actions }: TopNavProps) {
  return (
    <header className="flex min-h-[var(--topbar-h)] items-center gap-[var(--space-3)] border-b border-[var(--border-glass)] px-[var(--space-4)]">
      <nav aria-label="Primary" className="flex min-w-0 flex-1 items-center gap-[var(--space-3)]">
        {brand ? <div className="min-w-0 shrink-0">{brand}</div> : null}
        <NavList items={items} label="Primary" />
        {actions ? <div className="ml-auto flex shrink-0 items-center gap-[var(--space-2)]">{actions}</div> : null}
      </nav>
    </header>
  );
}

export interface MobileNavItem {
  id: string;
  label: string;
  icon?: IconName;
}

export interface MobileNavProps {
  items: MobileNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
}

export function MobileNav({ items, activeId, onSelect }: MobileNavProps) {
  return (
    <nav
      aria-label="Mobile"
      className="ds-nav safe-bottom fixed inset-x-0 bottom-0 z-[var(--z-nav)] justify-around border-t border-[var(--border-glass)] bg-[var(--surface-glass-strong)] px-[var(--space-2)] backdrop-blur"
      style={{ paddingBottom: "max(var(--space-2), env(safe-area-inset-bottom))" }}
    >
      {items.map((item) => {
        const isActive = item.id === activeId;
        return (
          <button
            key={item.id}
            type="button"
            aria-label={item.label}
            aria-current={isActive ? "page" : undefined}
            onClick={() => onSelect(item.id)}
            className={[
              "ds-nav__item ds-focusable relative min-h-[var(--tap-min)] min-w-[var(--tap-min)] flex-1 flex-col justify-center gap-[var(--space-1)]",
              isActive ? "ds-nav__item--active" : "",
            ]
              .filter(Boolean)
              .join(" ")}
          >
            {isActive ? <span aria-hidden className="ds-nav__indicator" /> : null}
            {item.icon ? <Icon name={item.icon} aria-hidden /> : null}
            <span className="ds-nav__item__label text-[var(--text-xs)]">{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

export interface BreadcrumbItem {
  label: string;
  to?: string;
  href?: string;
  onClick?: () => void;
}

export interface BreadcrumbsProps {
  items: BreadcrumbItem[];
}

export function Breadcrumbs({ items }: BreadcrumbsProps) {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="ds-breadcrumb">
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          const className = "ds-focusable rounded-[var(--radius-sm)] px-[var(--space-1)]";
          const content = <span className="min-w-0 truncate">{item.label}</span>;
          return (
            <li key={`${item.label}-${index}`} className="flex min-w-0 items-center gap-[var(--space-2)]">
              {index > 0 ? <Icon name="chevron-right" aria-hidden className="text-[var(--text-disabled)]" /> : null}
              {isLast ? (
                <span aria-current="page" className={`${className} font-bold text-[var(--text-strong)]`}>
                  {content}
                </span>
              ) : item.href || item.to ? (
                <a href={item.href ?? item.to} onClick={item.onClick} className={className}>
                  {content}
                </a>
              ) : item.onClick ? (
                <button type="button" onClick={item.onClick} className={className}>
                  {content}
                </button>
              ) : (
                <span className={className}>{content}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export interface CommandLauncherProps {
  onClick: () => void;
  label?: string;
}

export function CommandLauncher({ onClick, label = "Open command menu" }: CommandLauncherProps) {
  return (
    <Button
      variant="fab"
      iconOnly
      leftIcon="command"
      aria-label={label}
      onClick={onClick}
      className="fixed bottom-[var(--space-6)] right-[var(--space-6)] z-[var(--z-nav)]"
    />
  );
}
