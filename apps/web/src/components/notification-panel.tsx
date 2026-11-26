import { useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useReducedMotion } from "../lib/reduced-motion.js";
import { SectionTitle, useEscape, useFocusTrap, useScrollLock } from "@gp/ui";
import { ArrowRight, X } from "lucide-react";
import { NotificationList } from "./notification-list.js";
import type { AppNotification } from "../app/store.js";

/**
 * Notification panel — slides in from the bell. The list itself is shared with
 * /notifications so the full-page view is a real page rather than a fixed modal.
 */
export function NotificationPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const reduced = useReducedMotion();
  useEscape(onClose, open);
  useScrollLock(open);
  useFocusTrap(ref, open);

  if (!open) return null;
  return (
    <div
      id="notification-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby="notification-panel-heading"
      className="fixed inset-0 z-50 flex"
    >
      <button
        type="button"
        aria-label="Close notifications"
        onClick={onClose}
        className="absolute inset-0 bg-black/60"
      />
      <div
        ref={ref}
        className="fixed inset-y-0 right-0 z-50 flex holo-panel w-full max-w-md flex-col border-l border-[var(--border)] shadow-xl"
        style={{ animation: reduced ? undefined : "sheet-in var(--dur-sheet) var(--ease)" }}
      >
        <div className="safe-top flex items-center justify-between border-b border-[var(--border)] p-4">
          <div id="notification-panel-heading"><SectionTitle>Notifications</SectionTitle></div>
          <button
            type="button"
            aria-label="Open full notification center"
            onClick={() => {
              onClose();
              navigate("/notifications");
            }}
            className="mr-1 grid h-10 w-10 place-items-center rounded-[var(--radius-input)] text-[var(--text-muted)] hover:bg-[var(--surface-2)]"
          >
            <ArrowRight size={18} />
          </button>
          <button
            type="button"
            aria-label="Close panel"
            onClick={onClose}
            className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-input)] text-[var(--text-muted)] hover:bg-[var(--surface-2)]"
          >
            <X size={18} />
          </button>
        </div>
        <NotificationList onNavigate={onClose} />
      </div>
    </div>
  );
}

export type { AppNotification };
