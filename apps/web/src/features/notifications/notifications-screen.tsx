import { useEffect } from "react";
import { useDispatch } from "react-redux";
import { SectionTitle } from "@gp/ui";
import { notificationReadAll } from "../../app/store.js";
import { NotificationPanel } from "../../components/notification-panel.js";

/**
 * Notifications screen — full-page view of all in-app notifications.
 * Opens via the drawer link or deep link.
 */
export function NotificationsScreen() {
  const dispatch = useDispatch();

  useEffect(() => {
    dispatch(notificationReadAll());
  }, [dispatch]);

  return (
    <div className="flex flex-col gap-4 p-4">
      <SectionTitle>Notifications</SectionTitle>
      <NotificationPanel open onClose={() => {}} />
    </div>
  );
}
