import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type Dispatch,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { Button } from "./button.js";
import { Icon, type IconName } from "./icons.js";
import { useClickOutside, useListNavigation, useOverlayPosition } from "./interactions.js";
import { useEscape, useFocusTrap, useScrollLock } from "./interactive.js";

const MENU_CONTROL = "[data-ds-menu-control]:not([disabled])";

type MenuRole = "menu" | "listbox";
type ItemRole = "menuitem" | "menuitemcheckbox" | "option";

function useClampedIndex(count: number): [number, Dispatch<SetStateAction<number>>] {
  const [active, setActive] = useState(0);
  useEffect(() => {
    setActive((previous) => Math.min(previous, Math.max(0, count - 1)));
  }, [count]);
  return [active, setActive];
}

/** Roving tab order + focus for declarative menu children. */
function useMenuFocus(
  ref: RefObject<HTMLDivElement>,
  open: boolean,
  active: number,
  content: ReactNode,
): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!open) return;
    const controls = Array.from(ref.current?.querySelectorAll<HTMLElement>(MENU_CONTROL) ?? []);
    setCount((previous) => (previous === controls.length ? previous : controls.length));
    controls.forEach((control, index) => {
      control.tabIndex = index === active ? 0 : -1;
    });
  }, [ref, open, active, content]);

  useEffect(() => {
    if (!open || count === 0) return;
    const controls = Array.from(ref.current?.querySelectorAll<HTMLElement>(MENU_CONTROL) ?? []);
    controls[Math.min(active, count - 1)]?.focus({ preventScroll: true });
  }, [ref, open, active, count]);

  return count;
}

interface MenuPanelProps {
  panelRef?: RefObject<HTMLDivElement>;
  id?: string;
  label: string;
  role?: MenuRole;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onClick?: (event: ReactMouseEvent<HTMLDivElement>) => void;
  style?: CSSProperties;
  className?: string;
  children: ReactNode;
}

function MenuPanel({
  panelRef,
  id,
  label,
  role = "menu",
  onKeyDown,
  onClick,
  style,
  className = "",
  children,
}: MenuPanelProps) {
  return (
    <div
      ref={panelRef}
      id={id}
      role={role}
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onClick={onClick}
      style={style}
      className={["ds-menu ds-focusable", className].filter(Boolean).join(" ")}
    >
      {children}
    </div>
  );
}

export interface MenuItemData {
  id?: string;
  icon?: IconName;
  label: string;
  description?: string;
  shortcut?: string;
  disabled?: boolean;
  selected?: boolean;
  danger?: boolean;
  onSelect?: () => void;
  /** Decorative or supplemental content supplied by the caller. */
  trailing?: ReactNode;
}

export interface MenuItemProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "onSelect" | "role"> {
  icon?: IconName;
  label: string;
  description?: string;
  shortcut?: string;
  disabled?: boolean;
  selected?: boolean;
  danger?: boolean;
  /** Defined for checkbox-style items; drives `role="menuitemcheckbox"`. */
  checked?: boolean;
  role?: ItemRole;
  onSelect?: () => void;
  children?: ReactNode;
}

export const MenuItem = forwardRef<HTMLButtonElement, MenuItemProps>(function MenuItem(
  {
    icon,
    label,
    description,
    shortcut,
    disabled,
    selected,
    danger,
    checked,
    role,
    onSelect,
    className = "",
    children,
    onClick,
    ...rest
  },
  ref,
) {
  const isCheckbox = checked !== undefined;
  const resolvedRole = role ?? (isCheckbox ? "menuitemcheckbox" : "menuitem");
  // SearchSuggestions renders these as role="option", where aria-selected is
  // required and is also the only attribute the highlight CSS targets.
  // data-selected alone left options unannounced and unhighlighted.
  return (
    <Button
      {...rest}
      ref={ref}
      type="button"
      magnetic={false}
      role={resolvedRole}
      disabled={disabled}
      aria-checked={checked !== undefined ? checked : undefined}
      aria-selected={!isCheckbox && role === "option" && selected !== undefined ? selected : undefined}
      data-selected={!isCheckbox && selected ? "" : undefined}
      aria-keyshortcuts={shortcut || undefined}
      data-ds-menu-control=""
      data-danger={danger ? "" : undefined}
      className={[
        "ds-menu__item ds-focusable justify-start [&>span]:w-full [&>span]:justify-start",
        danger ? "text-[var(--danger)]" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) onSelect?.();
      }}
    >
      {icon ? <Icon name={icon} aria-hidden /> : null}
      <span className="flex min-w-0 flex-1 flex-col items-start">
        <span className="w-full truncate text-left">{label}</span>
        {description ? <span className="ds-help w-full truncate text-left">{description}</span> : null}
      </span>
      {shortcut ? <kbd className="ds-meta shrink-0">{shortcut}</kbd> : null}
      {children}
    </Button>
  );
});

export function MenuSeparator() {
  return <div role="separator" className="ds-menu__separator" />;
}

export interface DropdownMenuProps {
  label: string;
  /** Either one of the supplied menu icons or custom content rendered inside the Button. */
  trigger?: "menu" | "chevron-down" | ReactNode;
  items?: MenuItemData[];
  children?: ReactNode;
  align?: "start" | "end";
  disabled?: boolean;
}

export function DropdownMenu({
  label,
  trigger = "chevron-down",
  items,
  children,
  align = "start",
  disabled = false,
}: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const [alignedLeft, setAlignedLeft] = useState<number | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const position = useOverlayPosition(triggerRef, open);
  const enabledCount = items?.filter((item) => !item.disabled).length ?? 0;
  const [active, setActive] = useClampedIndex(enabledCount);
  const focusKey = items ? items.map((item) => item.id ?? item.label).join("|") : children;
  const domCount = useMenuFocus(menuRef, open, active, focusKey);
  const count = items ? enabledCount : domCount;

  useEffect(() => {
    setActive((previous) => Math.min(previous, Math.max(0, count - 1)));
  }, [count, setActive]);

  useEffect(() => {
    if (!open) return;
    const triggerNode = triggerRef.current;
    const menuNode = menuRef.current;
    if (!triggerNode || !menuNode) return;
    if (align === "end") {
      const rect = triggerNode.getBoundingClientRect();
      const width = menuNode.offsetWidth;
      setAlignedLeft(Math.max(0, Math.min(rect.right - width, window.innerWidth - width)));
    } else {
      setAlignedLeft(null);
    }
  }, [open, align, position.left, position.top]);

  const close = useCallback(() => {
    setOpen(false);
    setAlignedLeft(null);
    triggerRef.current?.focus({ preventScroll: true });
  }, []);

  useClickOutside(wrapperRef, close, open);
  useEscape(close, open);

  const navigate = useListNavigation(count, active, setActive);
  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => navigate(event);
  const closeOnItemClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest(MENU_CONTROL)) close();
  };

  const iconName: IconName | undefined =
    trigger === "menu" ? "menu" : trigger === "chevron-down" ? "chevron-down" : undefined;
  const customTrigger = iconName ? null : trigger;

  return (
    <div ref={wrapperRef} className="relative inline-flex min-w-0">
      <Button
        ref={triggerRef}
        variant="ghost"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        leftIcon={iconName}
        rightIcon={trigger === "menu" ? "chevron-down" : undefined}
        onClick={() => setOpen((previous) => !previous)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setActive(0);
            setOpen(true);
          }
        }}
      >
        {iconName ? label : customTrigger}
      </Button>
      {open ? (
        <MenuPanel
          panelRef={menuRef}
          id={menuId}
          label={label}
          onKeyDown={onPanelKeyDown}
          onClick={closeOnItemClick}
          className="fixed min-w-[var(--card-min-w)]"
          style={{
            top: position.top,
            left: alignedLeft ?? position.left,
            maxWidth: "calc(100vw - var(--space-8))",
          }}
        >
          {items
            ? items.map((item, index) => (
                <MenuItem
                  key={item.id ?? `${item.label}-${index}`}
                  icon={item.icon}
                  label={item.label}
                  description={item.description}
                  shortcut={item.shortcut}
                  disabled={item.disabled}
                  selected={item.selected}
                  danger={item.danger}
                  onSelect={() => {
                    item.onSelect?.();
                    close();
                  }}
                >
                  {item.trailing}
                </MenuItem>
              ))
            : children}
        </MenuPanel>
      ) : null}
    </div>
  );
}

export interface ContextMenuProps {
  children: ReactNode;
  items: MenuItemData[];
}

export function ContextMenu({ children, items }: ContextMenuProps) {
  const [open, setOpen] = useState(false);
  const [point, setPoint] = useState({ x: 0, y: 0 });
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const position = useOverlayPosition(anchorRef, open);
  const enabledCount = items.filter((item) => !item.disabled).length;
  const [active, setActive] = useClampedIndex(enabledCount);
  const focusKey = items.map((item) => item.id ?? item.label).join("|");
  const domCount = useMenuFocus(menuRef, open, active, focusKey);

  useEffect(() => {
    setActive((previous) => Math.min(previous, Math.max(0, domCount - 1)));
  }, [domCount, setActive]);

  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }, []);

  useClickOutside(wrapperRef, close, open);
  useEscape(close, open);

  const navigate = useListNavigation(enabledCount || domCount, active, setActive);
  const openAt = (x: number, y: number) => {
    setPoint({ x, y });
    setActive(0);
    setOpen(true);
  };
  const openAtCenter = () => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    openAt((rect?.left ?? 0) + (rect?.width ?? 0) / 2, (rect?.top ?? 0) + (rect?.height ?? 0) / 2);
  };

  return (
    <span
      ref={wrapperRef}
      className="relative inline-block"
      onContextMenu={(event) => {
        event.preventDefault();
        openAt(event.clientX, event.clientY);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label="Open context menu"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={openAtCenter}
        className="ds-focusable sr-only focus:not-sr-only focus:fixed focus:left-[var(--space-2)] focus:top-[var(--space-2)] focus:z-[var(--z-dropdown)]"
      >
        Open context menu
      </button>
      {children}
      {open ? (
        <>
          <span
            ref={anchorRef}
            aria-hidden
            className="pointer-events-none fixed"
            style={{ top: point.y, left: point.x }}
          />
          <MenuPanel
            panelRef={menuRef}
            id={menuId}
            label="Context menu"
            onKeyDown={(event) => navigate(event)}
            onClick={(event) => {
              if ((event.target as HTMLElement).closest(MENU_CONTROL)) close();
            }}
            className="fixed min-w-[var(--card-min-w)]"
            style={{
              top: position.top,
              left: position.left,
              maxWidth: "calc(100vw - var(--space-8))",
            }}
          >
            {items.map((item, index) => (
              <MenuItem
                key={item.id ?? `${item.label}-${index}`}
                icon={item.icon}
                label={item.label}
                description={item.description}
                shortcut={item.shortcut}
                disabled={item.disabled}
                selected={item.selected}
                danger={item.danger}
                onSelect={() => {
                  item.onSelect?.();
                  close();
                }}
              >
                {item.trailing}
              </MenuItem>
            ))}
          </MenuPanel>
        </>
      ) : null}
    </span>
  );
}

export interface UserMenuProps {
  name: string;
  /** A string is treated as an image URL; any other node is rendered as supplied. */
  avatar?: string | ReactNode;
  items: MenuItemData[];
}

export function UserMenu({ name, avatar, items }: UserMenuProps) {
  const initial = (name.trim()[0] ?? "?").toUpperCase();
  const avatarNode =
    typeof avatar === "string" ? (
      <img
        src={avatar}
        alt=""
        className="h-[var(--avatar-sm)] w-[var(--avatar-sm)] rounded-full object-cover"
      />
    ) : (
      avatar
    );
  return (
    <DropdownMenu
      label={name.trim() || "Account"}
      trigger={
        <span className="inline-flex min-w-0 items-center gap-[var(--space-2)]">
          {avatarNode ?? (
            <span
              aria-hidden
              className="grid h-[var(--avatar-sm)] w-[var(--avatar-sm)] shrink-0 place-items-center rounded-full bg-[var(--grad-brand)] text-[var(--text-xs)] font-bold text-[var(--text-on-accent)]"
            >
              {initial}
            </span>
          )}
          <span className="truncate">{name}</span>
        </span>
      }
      items={items}
      align="end"
    />
  );
}

export interface NotificationItemData {
  id: string;
  title: string;
  description?: string;
  unread?: boolean;
  icon?: IconName;
  onSelect?: () => void;
}

export interface NotificationMenuProps {
  count: number;
  items: NotificationItemData[];
  onMarkAllRead?: () => void;
}

export function NotificationMenu({ count, items, onMarkAllRead }: NotificationMenuProps) {
  const visibleCount = Math.max(0, Math.trunc(count));
  return (
    <DropdownMenu
      label={visibleCount > 0 ? `Notifications, ${visibleCount} unread` : "Notifications"}
      trigger={
        <span className="inline-flex min-w-0 items-center gap-[var(--space-2)]">
          <Icon name="notifications" aria-hidden />
          <span aria-hidden>Notifications</span>
          {visibleCount > 0 ? (
            <>
              <span aria-hidden className="ds-unread" />
              <span aria-hidden className="brand-badge">{visibleCount}</span>
            </>
          ) : null}
        </span>
      }
      align="end"
    >
      {onMarkAllRead ? (
        <>
          <MenuItem icon="check" label="Mark all read" onSelect={onMarkAllRead} />
          <MenuSeparator />
        </>
      ) : null}
      {items.map((item) => (
        <MenuItem
          key={item.id}
          icon={item.icon}
          label={item.title}
          description={item.description}
          onSelect={item.onSelect}
        >
          {item.unread ? (
            <>
              <span className="sr-only">Unread</span>
              <span aria-hidden className="ds-unread" />
            </>
          ) : null}
        </MenuItem>
      ))}
    </DropdownMenu>
  );
}

export type SearchSuggestion =
  | string
  | {
      id: string;
      label: string;
      description?: string;
      icon?: IconName;
    };

export interface SearchSuggestionsProps {
  value: string;
  suggestions: SearchSuggestion[];
  onSelect: (suggestion: SearchSuggestion) => void;
  onClear?: () => void;
  /** When supplied, the field is editable; otherwise it is a controlled read-only search. */
  onChange?: (value: string) => void;
}

export function SearchSuggestions({
  value,
  suggestions,
  onSelect,
  onClear,
  onChange,
}: SearchSuggestionsProps) {
  const [active, setActive] = useClampedIndex(suggestions.length);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = (index: number) => `${baseId}-option-${index}`;
  const normalized = useMemo<Array<{ id: string; label: string; description?: string; icon?: IconName }>>(
    () =>
      suggestions.map((suggestion, index) =>
        typeof suggestion === "string"
          ? { id: `${suggestion}-${index}`, label: suggestion }
          : suggestion,
      ),
    [suggestions],
  );
  const navigate = useListNavigation(suggestions.length, active, setActive);

  return (
    <div className="ds-field w-full">
      <div className="relative">
        <input
          id={baseId}
          type="search"
          role="combobox"
          aria-label="Search"
          aria-autocomplete="list"
          aria-expanded={normalized.length > 0}
          aria-controls={listId}
          aria-activedescendant={normalized.length > 0 ? optionId(active) : undefined}
          value={value}
          readOnly={!onChange}
          onChange={(event) => onChange?.(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              const suggestion = suggestions[active];
              if (suggestion !== undefined) {
                event.preventDefault();
                onSelect(suggestion);
              }
              return;
            }
            if (event.key === "Escape" && onClear) {
              event.preventDefault();
              onClear();
              return;
            }
            navigate(event);
          }}
          className="ds-control ds-focusable pr-[var(--control-h-md)]"
        />
        <Icon
          name="search"
          aria-hidden
          className="pointer-events-none absolute left-[var(--space-3)] top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
        />
        {onClear && value ? (
          <Button
            variant="ghost"
            iconOnly
            aria-label="Clear search"
            onClick={onClear}
            className="absolute right-[var(--space-1)] top-1/2 -translate-y-1/2"
          >
            <Icon name="close" aria-hidden />
          </Button>
        ) : null}
      </div>
      <MenuPanel
        id={listId}
        label="Search suggestions"
        role="listbox"
        onKeyDown={() => undefined}
        className="w-full"
      >
        {normalized.map((suggestion, index) => (
          <MenuItem
            key={suggestion.id}
            id={optionId(index)}
            role="option"
            label={suggestion.label}
            description={suggestion.description}
            icon={suggestion.icon}
            selected={index === active}
            tabIndex={-1}
            onMouseEnter={() => setActive(index)}
            onClick={() => {
              const original = suggestions[index];
              if (original !== undefined) onSelect(original);
            }}
          />
        ))}
      </MenuPanel>
    </div>
  );
}

export interface FilterOption {
  id: string;
  label: string;
  checked: boolean;
}

export interface FilterMenuProps {
  label: string;
  options: FilterOption[];
  onToggle: (id: string) => void;
}

export function FilterMenu({ label, options, onToggle }: FilterMenuProps) {
  return (
    <DropdownMenu
      label={label}
      align="end"
      trigger={
        <span className="inline-flex items-center gap-[var(--space-2)]">
          <Icon name="filter" aria-hidden />
          <span>{label}</span>
        </span>
      }
    >
      {options.map((option) => (
        <MenuItem
          key={option.id}
          checked={option.checked}
          label={option.label}
          icon={option.checked ? "check" : undefined}
          onSelect={() => onToggle(option.id)}
        />
      ))}
    </DropdownMenu>
  );
}

export interface CommandItem {
  id: string;
  label: string;
  icon?: IconName;
  shortcut?: string;
  run: () => void;
}

export interface CommandMenuProps {
  open: boolean;
  onClose: () => void;
  commands: CommandItem[];
  placeholder?: string;
}

export function CommandMenu({ open, onClose, commands, placeholder = "Search commands" }: CommandMenuProps) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useClampedIndex(commands.length);
  const dialogRef = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = (index: number) => `${baseId}-option-${index}`;
  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    if (!term) return commands;
    return commands.filter((command) => command.label.toLocaleLowerCase().includes(term));
  }, [commands, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
  }, [open, setActive]);

  useEffect(() => {
    setActive((previous) => Math.min(previous, Math.max(0, filtered.length - 1)));
  }, [filtered.length, setActive]);

  useEscape(onClose, open);
  useScrollLock(open);
  useFocusTrap(dialogRef, open);

  const navigate = useListNavigation(filtered.length, active, setActive);
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[var(--z-modal)] grid place-items-start justify-center p-[var(--space-4)] pt-[var(--space-16)]">
      <button type="button" aria-label="Close command menu" onClick={onClose} className="ds-backdrop ds-focusable" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command menu"
        className="ds-dialog w-[min(40rem,100%)] ds-focusable"
        onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
          if (event.key === "Enter") {
            const command = filtered[active];
            if (command) {
              event.preventDefault();
              command.run();
              onClose();
            }
            return;
          }
          navigate(event);
        }}
      >
        <input
          autoFocus
          type="search"
          role="combobox"
          aria-label="Command search"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded={filtered.length > 0}
          aria-activedescendant={filtered.length > 0 ? optionId(active) : undefined}
          value={query}
          placeholder={placeholder}
          onChange={(event) => setQuery(event.target.value)}
          className="ds-control ds-focusable"
        />
        <MenuPanel
          id={listId}
          label="Commands"
          role="listbox"
          onKeyDown={() => undefined}
          className="mt-[var(--space-3)] w-full"
        >
          {filtered.map((command, index) => (
            <MenuItem
              key={command.id}
              id={optionId(index)}
              role="option"
              icon={command.icon}
              label={command.label}
              shortcut={command.shortcut}
              selected={index === active}
              tabIndex={-1}
              onMouseEnter={() => setActive(index)}
              onSelect={() => {
                command.run();
                onClose();
              }}
            />
          ))}
        </MenuPanel>
      </div>
    </div>
  );
}
