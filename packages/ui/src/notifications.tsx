import { useEffect, useId, type CSSProperties } from "react";
import { Button } from "./button.js";
import { Icon, type IconName } from "./icons.js";
import { TimeAgo } from "./interactive.js";
import { Card, CardBody, CardHeader } from "./primitives.js";

export type NotificationTone =
  | "success"
  | "error"
  | "warning"
  | "information"
  | "achievement"
  | "tournament"
  | "security"
  | "social";

export interface NotificationAction {
  label: string;
  onClick: () => void;
}

export interface NotificationData {
  id: string;
  tone: NotificationTone;
  title: string;
  body?: string;
  at?: string | number | Date;
  read?: boolean;
  action?: NotificationAction;
  icon?: IconName;
}

/** All dismissal handlers in this module identify the notification by id. */
export type NotificationIdHandler = (id: string) => void;

const ALERT_TONES: ReadonlySet<NotificationTone> = new Set<NotificationTone>([
  "error",
  "warning",
  "security",
]);

const TONE_CLASS: Record<NotificationTone, string> = {
  success: "ds-toast--success",
  error: "ds-toast--error",
  warning: "ds-toast--warning",
  information: "ds-toast--info",
  achievement: "ds-toast--achievement",
  tournament: "ds-toast--tournament",
  security: "ds-toast--security",
  social: "ds-toast--social",
};

const TONE_ICON: Record<NotificationTone, IconName> = {
  success: "check",
  error: "alert",
  warning: "alert",
  information: "info",
  achievement: "trophy",
  tournament: "trophy",
  security: "shield",
  social: "users",
};

export interface ToastProps {
  notification: NotificationData;
  onDismiss?: NotificationIdHandler;
  /** Milliseconds before an auto-dismiss is requested; 0 keeps the toast until dismissed. */
  duration?: number;
  /** Optional observer callback invoked after the notification's own action handler. */
  onAction?: (notification: NotificationData) => void;
}

export function Toast({ notification, onDismiss, duration = 0, onAction }: ToastProps) {
  useEffect(() => {
    if (!onDismiss || duration <= 0) return;
    const timer = window.setTimeout(() => onDismiss(notification.id), duration);
    return () => window.clearTimeout(timer);
  }, [duration, notification.id, onDismiss]);

  const role = ALERT_TONES.has(notification.tone) ? "alert" : "status";
  const action = notification.action;

  return (
    <div
      role={role}
      aria-atomic="true"
      data-tone={notification.tone}
      className={`ds-toast ${TONE_CLASS[notification.tone]}`}
    >
      <div className="flex items-start gap-[var(--space-3)]">
        <span aria-hidden className="text-[var(--ds-toast-accent)]">
          <Icon name={notification.icon ?? TONE_ICON[notification.tone]} size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="ds-toast__title">{notification.title}</p>
          {notification.body ? <p className="ds-toast__body">{notification.body}</p> : null}
          {notification.at ? (
            <p className="ds-meta mt-[var(--space-2)]">
              <TimeAgo at={notification.at} />
            </p>
          ) : null}
          {action ? (
            <div className="mt-[var(--space-2)]">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                magnetic={false}
                onClick={() => {
                  action.onClick();
                  onAction?.(notification);
                }}
              >
                {action.label}
              </Button>
            </div>
          ) : null}
        </div>
        {onDismiss ? (
          <Button
            type="button"
            variant="ghost"
            iconOnly
            magnetic={false}
            aria-label={`Dismiss ${notification.title}`}
            onClick={() => onDismiss(notification.id)}
          >
            <Icon name="close" size={18} />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export type ToastPosition =
  | "top-right"
  | "top-left"
  | "bottom-right"
  | "bottom-left"
  | "top-center"
  | "bottom-center";

const POSITION_STYLES: Record<ToastPosition, CSSProperties> = {
  "top-right": { top: "var(--space-4)", right: "var(--space-4)" },
  "top-left": { top: "var(--space-4)", left: "var(--space-4)" },
  "bottom-right": { bottom: "var(--space-4)", right: "var(--space-4)" },
  "bottom-left": { bottom: "var(--space-4)", left: "var(--space-4)" },
  "top-center": { top: "var(--space-4)", left: "50%", transform: "translateX(-50%)" },
  "bottom-center": { bottom: "var(--space-4)", left: "50%", transform: "translateX(-50%)" },
};

export interface ToastViewportProps {
  toasts: NotificationData[];
  onDismiss: NotificationIdHandler;
  position?: ToastPosition;
  /** Milliseconds before a toast auto-dismisses; 0 keeps it until dismissed. */
  duration?: number;
}

/**
 * Renders only the notifications supplied by the caller; it owns no queue.
 * Each Toast carries its own `role="status"`/`role="alert"` so the viewport
 * deliberately does not add a competing `aria-live` region.
 */
export function ToastViewport({ toasts, onDismiss, position = "top-right", duration = 0 }: ToastViewportProps) {
  return (
    <div
      role="region"
      aria-label="Notifications"
      className="pointer-events-none fixed z-[var(--z-toast)] flex max-w-md flex-col gap-[var(--space-3)]"
      style={POSITION_STYLES[position]}
    >
      {toasts.map((notification) => (
        <div key={notification.id} className="pointer-events-auto">
          <Toast notification={notification} onDismiss={onDismiss} duration={duration} />
        </div>
      ))}
    </div>
  );
}

export interface NotificationCenterProps {
  notifications: NotificationData[];
  onMarkRead?: NotificationIdHandler;
  onMarkAllRead?: () => void;
  onDismiss?: NotificationIdHandler;
  emptyMessage?: string;
}

export function NotificationCenter({
  notifications,
  onMarkRead,
  onMarkAllRead,
  onDismiss,
  emptyMessage = "No notifications yet.",
}: NotificationCenterProps) {
  return (
    <Card variant="notification" aria-label="Notification center">
      <CardHeader className="flex items-center justify-between gap-[var(--space-3)]">
        <h2 className="ds-heading">Notifications</h2>
        {onMarkAllRead ? (
          <Button type="button" size="sm" variant="ghost" magnetic={false} onClick={onMarkAllRead}>
            Mark all read
          </Button>
        ) : null}
      </CardHeader>
      <CardBody>
        {notifications.length === 0 ? (
          <p className="ds-body">{emptyMessage}</p>
        ) : (
          <ul aria-label="Notifications" className="flex flex-col gap-[var(--space-3)]">
            {notifications.map((notification) => {
              const unread = !notification.read;
              return (
                <li
                  key={notification.id}
                  data-tone={notification.tone}
                  className={`flex items-start gap-[var(--space-3)] border-b border-[var(--border-subtle)] pb-[var(--space-3)] last:border-0 last:pb-0 ${TONE_CLASS[notification.tone]}`}
                >
                  {unread ? (
                    <>
                      <span aria-hidden className="ds-unread mt-[var(--space-2)]" />
                      <span className="sr-only">Unread: </span>
                    </>
                  ) : (
                    <span aria-hidden className="mt-[var(--space-2)] w-[var(--space-2)] shrink-0" />
                  )}
                  <span aria-hidden className="mt-[var(--space-1)] shrink-0 text-[var(--ds-toast-accent)]">
                    <Icon name={notification.icon ?? TONE_ICON[notification.tone]} size={18} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="ds-toast__title">{notification.title}</p>
                    {notification.body ? <p className="ds-toast__body">{notification.body}</p> : null}
                    {notification.at ? (
                      <p className="ds-meta mt-[var(--space-1)]">
                        <TimeAgo at={notification.at} />
                      </p>
                    ) : null}
                    <div className="mt-[var(--space-2)] flex flex-wrap gap-[var(--space-2)]">
                      {notification.action ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          magnetic={false}
                          onClick={notification.action.onClick}
                        >
                          {notification.action.label}
                        </Button>
                      ) : null}
                      {unread && onMarkRead ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          magnetic={false}
                          onClick={() => onMarkRead(notification.id)}
                        >
                          Mark read
                        </Button>
                      ) : null}
                      {onDismiss ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          magnetic={false}
                          onClick={() => onDismiss(notification.id)}
                        >
                          Dismiss
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}

export interface NotificationCategory {
  id: string;
  label: string;
  description: string;
}

export interface NotificationPreferencesProps {
  value: Record<string, boolean>;
  onChange: (id: string, enabled: boolean) => void;
  categories: NotificationCategory[];
}

/** Controlled rows: the checkbox state comes only from `value`. */
export function NotificationPreferences({ value, onChange, categories }: NotificationPreferencesProps) {
  const idPrefix = useId();
  return (
    <div role="group" aria-label="Notification preferences" className="flex flex-col gap-[var(--space-3)]">
      {categories.map((category) => {
        const inputId = `${idPrefix}-${category.id}`;
        const descriptionId = `${inputId}-description`;
        return (
          <label
            key={category.id}
            htmlFor={inputId}
            className="ds-choice w-full items-start rounded-[var(--radius-input)] border border-[var(--border-subtle)] p-[var(--space-3)]"
          >
            <input
              id={inputId}
              type="checkbox"
              checked={value[category.id] === true}
              aria-label={category.label}
              aria-describedby={descriptionId}
              onChange={(event) => onChange(category.id, event.target.checked)}
              className="mt-[var(--space-1)]"
            />
            <span className="min-w-0 flex-1">
              <span className="block font-bold text-[var(--text-strong)]">{category.label}</span>
              <span id={descriptionId} className="ds-help block">
                {category.description}
              </span>
            </span>
          </label>
        );
      })}
    </div>
  );
}
