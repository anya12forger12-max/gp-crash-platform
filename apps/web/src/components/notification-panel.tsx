import { useRef } from "react";
import { IconButton, SectionTitle, useEscape, useFocusTrap, useScrollLock } from "@gp/ui";
import { NotificationList } from "./notification-list.js";
import { OverlayMotion } from "./transition/transition-engine.js";
import type { AppNotification } from "../app/store.js";

/**
 * Notification panel — slides in from the bell. The list itself is shared with
 * /notifications so the full-page view is a real page rather than a fixed modal.
 * Its open/close timing comes from the shared transition engine; the panel skin
 * uses the same surface/glass tokens as every other dialog surface.
 */
export function NotificationPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEscape(onClose, open);
  useScrollLock(open);
  useFocusTrap(ref, open);

  return (
    <OverlayMotion active={open} className="fixed inset-0 z-[var(--z-modal)]" cue="open">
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
          className="ds-backdrop ds-focusable"
        />
        <div
          ref={ref}
          className="safe-top fixed inset-y-0 right-0 z-[var(--z-modal)] flex w-full max-w-md animate-drawer-in flex-col border-l border-[var(--border-glass)] bg-[var(--surface-glass-strong)] shadow-float"
        >
          <div className="flex items-center justify-between border-b border-[var(--hairline)] p-4">
            <div id="notification-panel-heading"><SectionTitle>Notifications</SectionTitle></div>
            <IconButton label="Close panel" icon="close" variant="ghost" onClick={onClose} />
          </div>
          <NotificationList onNavigate={onClose} />
        </div>
      </div>
    </OverlayMotion>
  );
}

export type { AppNotification };
