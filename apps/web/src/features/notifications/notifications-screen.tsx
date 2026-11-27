import { useEffect } from "react";
import { useDispatch } from "react-redux";
import { Card, SectionTitle } from "@gp/ui";
import { notificationReadAll } from "../../app/store.js";
import { NotificationList } from "../../components/notification-list.js";

/**
 * Notifications screen — full-page view of all in-app notifications.
 * Opens via the drawer link or deep link. The panel's content is reused, but
 * this route is a normal page: no fixed overlay and no dead close button.
 */
export function NotificationsScreen() {
  const dispatch = useDispatch();

  useEffect(() => {
    dispatch(notificationReadAll());
  }, [dispatch]);

  return (
    <div className="motion-enter flex min-h-full flex-col gap-4 p-3 sm:p-4">
      <SectionTitle eyebrow="Your activity">Notifications</SectionTitle>
      <Card className="flex min-h-[60vh] flex-1 flex-col overflow-hidden p-0">
        <NotificationList />
      </Card>
    </div>
  );
}
