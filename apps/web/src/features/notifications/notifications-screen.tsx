import { SectionTitle } from "@gp/ui";
import { NotificationList } from "../../components/notification-list.js";
import { HoloPanel } from "../../components/holo-viz.js";

/**
 * Full-page notification center.
 *
 * The page deliberately does not mark everything read on mount: a player must
 * be able to review read/unread state. The bell, this page and the slide-in
 * panel all share the same list implementation and preferences.
 */
export function NotificationsScreen() {
  return (
    <div className="flex min-h-full flex-col gap-4 p-3 sm:p-4">
      <div>
        <SectionTitle eyebrow="Your activity">Notifications</SectionTitle>
        <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
          Events received by this session only. No alerts are generated for display.
        </p>
      </div>
      <HoloPanel accent="var(--info)" scan className="flex min-h-[60vh] flex-1 flex-col p-0">
        <NotificationList />
      </HoloPanel>
    </div>
  );
}
