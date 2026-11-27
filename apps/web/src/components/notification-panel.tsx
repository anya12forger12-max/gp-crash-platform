import { Sheet } from "@gp/ui";
import { NotificationList } from "./notification-list.js";
import type { AppNotification } from "../app/store.js";

/**
 * Notification panel — uses shared Sheet. The list itself is shared with
 * /notifications so the full-page view is a real page rather than a fixed modal.
 */
export function NotificationPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Notifications"
      side="right"
      id="notification-panel"
      className="safe-top flex w-full max-w-md flex-col"
    >
      <NotificationList onNavigate={onClose} />
    </Sheet>
  );
}

export type { AppNotification };
