import { Bell } from "lucide-react";
import { ART, PageFrame, PageIntro } from "../../components/visual-system.js";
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
    <PageFrame>
      <PageIntro
        eyebrow="Your activity"
        title="Notifications"
        artwork={ART.casino}
        icon={<Bell size={22} aria-hidden />}
        description="Events received by this session only. No alerts are generated for display."
      />
      <HoloPanel accent="var(--info)" scan className="flex min-h-[60vh] flex-1 flex-col p-0">
        <NotificationList />
      </HoloPanel>
    </PageFrame>
  );
}
