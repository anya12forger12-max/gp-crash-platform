import { useRef } from "react";
import { SectionTitle, useEscape, useFocusTrap, useScrollLock } from "@gp/ui";
import { X } from "lucide-react";
import { NotificationList } from "./notification-list.js";
import { OverlayMotion } from "./transition/transition-engine.js";
import type { AppNotification } from "../app/store.js";

/**
 * Notification panel — slides in from the bell. The list itself is shared with
 * /notifications so the full-page view is a real page rather than a fixed modal.
 * Its open/close timing comes from the shared transition engine.
 */
export function NotificationPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEscape(onClose, open);
  useScrollLock(open);
  useFocusTrap(ref, open);

  return (
    <OverlayMotion active={open} className="fixed inset-0 z-50" cue="open">
      <div
        id="notification-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="notification-panel-heading"
        className="absolute inset-0 flex"
      >
        <button
          type="button"
          aria-label="Close notifications"
          onClick={onClose}
          className="absolute inset-0 bg-black/60"
        />
        <div
          ref={ref}
          className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-[var(--border)] bg-[var(--surface)] shadow-xl"
          style={{ animation: "sheet-in var(--dur-sheet) var(--ease)" }}
        >
          <div className="safe-top flex items-center justify-between border-b border-[var(--border)] p-4">
            <div id="notification-panel-heading"><SectionTitle>Notifications</SectionTitle></div>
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
    </OverlayMotion>
  );
}

export type { AppNotification };
