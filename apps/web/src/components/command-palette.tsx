import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import { useEscape, useFocusTrap, useScrollLock } from "@gp/ui";
import { useReducedMotion } from "../lib/reduced-motion.js";
import { Compass, CornerDownLeft, Gamepad2, Search, Sparkles, UserRound, X } from "lucide-react";
import type { AppDispatch, RootState } from "../app/store.js";
import { commandUsed } from "../app/store.js";
import {
  COMMANDS,
  commandById,
  isRegisteredRoute,
  resolveCommand,
  suggestCommands,
  type CommandCategory,
  type CommandDefinition,
} from "../features/command/command-registry.js";

const CATEGORY_ICON: Record<CommandCategory, typeof Compass> = {
  Navigate: Compass,
  Discover: Sparkles,
  Account: UserRound,
  Play: Gamepad2,
};

/**
 * Floating command bar. Every action resolves through the registry and calls
 * react-router's navigate with a route that is statically registered. There is
 * no free-form URL execution and no simulated success state.
 */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const dispatch = useDispatch<AppDispatch>();
  const reduced = useReducedMotion();
  const recentIds = useSelector((s: RootState) => s.preferences.recentCommands);

  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [feedback, setFeedback] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEscape(onClose, open);
  useScrollLock(open);
  useFocusTrap(panelRef, open);

  const suggestions = useMemo(() => suggestCommands(query, 7), [query]);
  const recent = useMemo(
    () => recentIds.map(commandById).filter((c): c is CommandDefinition => Boolean(c)).slice(0, 4),
    [recentIds],
  );

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    setFeedback(null);
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => setActive(0), [query]);

  function execute(command: CommandDefinition): void {
    if (!isRegisteredRoute(command.route)) {
      setFeedback("That command is unavailable. No navigation was performed.");
      return;
    }
    setFeedback(`Navigating to ${command.label}…`);
    dispatch(commandUsed(command.id));
    navigate(command.route);
    onClose();
  }

  function submit(): void {
    const resolved = resolveCommand(query);
    if (resolved) {
      execute(resolved);
      return;
    }
    const fallback = suggestions[active] ?? suggestions[0];
    if (fallback) {
      execute(fallback);
      return;
    }
    setFeedback("No command matched. Try “lobby”, “wallet”, “profile” or press Esc.");
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((i) => (suggestions.length === 0 ? 0 : (i + 1) % suggestions.length));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => (suggestions.length === 0 ? 0 : (i - 1 + suggestions.length) % suggestions.length));
    } else if (event.key === "Enter") {
      event.preventDefault();
      submit();
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center px-3 pt-[max(12vh,64px)]">
      <button
        type="button"
        aria-label="Close command bar"
        onClick={onClose}
        className="absolute inset-0 bg-black/65"
        style={{ animation: reduced ? undefined : "fade-in 180ms ease-out" }}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command center command bar"
        className="holo-panel relative w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--hairline)] bg-[var(--glass-strong)] shadow-2xl"
        style={{ animation: reduced ? undefined : "sheet-in var(--dur-sheet) var(--ease)" }}
      >
        <div className="holo-scan" aria-hidden />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          className="flex items-center gap-3 border-b border-[var(--hairline)] px-4"
        >
          <Search size={20} className="shrink-0 text-[var(--primary)]" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            maxLength={120}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-options"
            aria-autocomplete="list"
            aria-activedescendant={suggestions[active] ? `command-option-${suggestions[active].id}` : undefined}
            aria-label="Type a command, for example: open wallet"
            placeholder="Search or run a command…  (Ctrl+K)"
            className="h-14 w-full bg-transparent text-[var(--text-base)] text-[var(--text)] outline-none placeholder:text-[var(--text-muted)]"
          />
          <button type="button" aria-label="Close" onClick={onClose} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-2)]">
            <X size={17} />
          </button>
        </form>

        <div className="max-h-[52vh] overflow-y-auto p-2">
          {recent.length > 0 && !query ? (
            <div className="px-2 pb-1 pt-2">
              <p className="text-[var(--text-xs)] font-bold uppercase tracking-[0.16em] text-[var(--text-muted)]">Recent commands</p>
            </div>
          ) : null}
          {!query && recent.length > 0 ? (
            <ul aria-label="Recent commands">
              {recent.map((command, i) => (
                <CommandRow
                  key={`recent-${command.id}`}
                  command={command}
                  active={suggestions[active]?.id === command.id}
                  index={`recent-${i}`}
                  onHover={() => setActive(Math.max(0, suggestions.findIndex((s) => s.id === command.id)))}
                  onSelect={() => execute(command)}
                  showRecent
                />
              ))}
            </ul>
          ) : null}

          <div className="px-2 pb-1 pt-3">
            <p className="text-[var(--text-xs)] font-bold uppercase tracking-[0.16em] text-[var(--text-muted)]">
              {query ? "Matching commands" : "Suggested commands"}
            </p>
          </div>
          {suggestions.length > 0 ? (
            <ul id="command-options" role="listbox" aria-label="Command suggestions">
              {suggestions.map((command, i) => (
                <CommandRow
                  key={command.id}
                  command={command}
                  active={i === active}
                  index={command.id}
                  onHover={() => setActive(i)}
                  onSelect={() => execute(command)}
                />
              ))}
            </ul>
          ) : (
            <p className="px-3 py-6 text-center text-[var(--text-sm)] text-[var(--text-muted)]">
              No command matched “{query.slice(0, 60)}”. Nothing was opened.
            </p>
          )}

          {!query ? (
            <p className="px-3 pb-2 pt-3 text-center text-[var(--text-xs)] text-[var(--text-muted)]">
              {COMMANDS.length} commands available · ↑↓ to move · Enter to run · Esc to close
            </p>
          ) : null}
        </div>

        <div className="flex min-h-9 items-center gap-2 border-t border-[var(--hairline)] px-4 py-2">
          <span role="status" aria-live="polite" className="text-[var(--text-xs)] text-[var(--text-muted)]">
            {feedback ?? "Commands navigate within this app only."}
          </span>
          {feedback ? <CornerDownLeft size={13} className="ml-auto shrink-0 text-[var(--primary)]" aria-hidden /> : null}
        </div>
      </div>
    </div>
  );
}

function CommandRow({
  command,
  active,
  index,
  onHover,
  onSelect,
  showRecent = false,
}: {
  command: CommandDefinition;
  active: boolean;
  index: string;
  onHover: () => void;
  onSelect: () => void;
  showRecent?: boolean;
}) {
  const Icon = CATEGORY_ICON[command.category];
  return (
    <li id={`command-option-${index}`} role="option" aria-selected={active}>
      <button
        type="button"
        tabIndex={-1}
        onMouseEnter={onHover}
        onClick={onSelect}
        className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
          active ? "bg-[color-mix(in_srgb,var(--primary)_16%,transparent)]" : "hover:bg-[var(--surface-2)]"
        }`}
      >
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[color-mix(in_srgb,var(--primary)_12%,transparent)] text-[var(--primary)]">
          <Icon size={17} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[var(--text-sm)] font-semibold text-[var(--text)]">{command.label}</span>
          <span className="block truncate text-[var(--text-xs)] text-[var(--text-muted)]">{command.description}</span>
        </span>
        <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
          {showRecent ? "recent" : command.category}
        </span>
      </button>
    </li>
  );
}
