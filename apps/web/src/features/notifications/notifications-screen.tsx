import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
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
  const navigate = useNavigate();

  useEffect(() => {
    dispatch(notificationReadAll());
  }, [dispatch]);

  return (
    <div className="flex flex-col gap-4 p-4">
      <SectionTitle>Notifications</SectionTitle>
      {/* The panel is a modal sheet; give its close controls a real destination
          instead of a no-op that stranded users behind an inert backdrop. */}
      <NotificationPanel open onClose={() => navigate(-1)} />
    </div>
  );
}
