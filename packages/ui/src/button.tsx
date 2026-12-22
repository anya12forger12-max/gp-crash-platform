import { forwardRef } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useMagnetic } from "./interactions.js";
import { Icon, type IconName } from "./icons.js";

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "gold"
  | "ghost"
  | "outlined"
  | "holographic"
  | "danger"
  | "success"
  | "warning"
  | "icon"
  | "fab"
  | "cinematic";

export type ButtonSize = "sm" | "md" | "lg";
export type ButtonFeedback = "success" | "error";

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "ds-button--primary",
  secondary: "ds-button--secondary",
  gold: "ds-button--gold",
  ghost: "ds-button--ghost",
  outlined: "ds-button--outlined",
  holographic: "ds-button--outlined",
  danger: "ds-button--danger",
  success: "ds-button--success",
  warning: "ds-button--gold",
  icon: "ds-button--secondary ds-button--icon",
  fab: "ds-button--primary ds-button--fab",
  cinematic: "ds-button--cinematic",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "ds-button--sm",
  md: "",
  lg: "ds-button--lg",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  fullWidth?: boolean;
  magnetic?: boolean;
  /** Transient result feedback; the button keeps its original action. */
  feedback?: ButtonFeedback;
  /** Optional leading/trailing glyphs from the shared icon library. */
  leftIcon?: IconName;
  rightIcon?: IconName;
  iconOnly?: boolean;
  children?: ReactNode;
}

/** Shared class builder for links that need the button look without a button element. */
export function buttonClasses({
  variant = "primary",
  size = "md",
  fullWidth = false,
  iconOnly = false,
  className = "",
}: Pick<ButtonProps, "variant" | "size" | "fullWidth" | "iconOnly" | "className"> = {}): string {
  return [
    "ds-button ds-focusable ds-sweep",
    VARIANTS[iconOnly && variant === "primary" ? "icon" : variant],
    SIZES[size],
    iconOnly || variant === "icon" || variant === "fab" ? "ds-button--icon" : "",
    fullWidth ? "w-full" : "",
    className,
  ].filter(Boolean).join(" ");
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "primary",
    size = "md",
    loading = false,
    fullWidth = false,
    magnetic = true,
    feedback,
    leftIcon,
    rightIcon,
    iconOnly = false,
    disabled,
    className = "",
    children,
    ...rest
  },
  forwardedRef,
) {
  const magneticRef = useMagnetic(0.16, magnetic && !(disabled || loading));
  const ref = (node: HTMLButtonElement | null) => {
    magneticRef.current = node;
    if (typeof forwardedRef === "function") forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  };
  const resolvedVariant = iconOnly && variant === "primary" ? "icon" : variant;
  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-interactive="button"
      data-loading={loading || undefined}
      data-state={feedback}
      className={buttonClasses({ variant: resolvedVariant, size, fullWidth, iconOnly: iconOnly || resolvedVariant === "icon" || resolvedVariant === "fab", className })}
      {...rest}
      aria-label={iconOnly ? rest["aria-label"] ?? "Action" : rest["aria-label"]}
    >
      <span aria-hidden className="ds-button__sheen" />
      <span className="relative inline-flex items-center justify-center gap-2">
        {loading ? <Spinner size={16} /> : null}
        {feedback === "success" && !loading ? <Icon name="check" size={16} /> : null}
        {feedback === "error" && !loading ? <Icon name="alert" size={16} /> : null}
        {leftIcon ? <Icon name={leftIcon} size={16} /> : null}
        {children}
        {rightIcon ? <Icon name={rightIcon} size={16} /> : null}
        {feedback === "success" ? <span className="sr-only">Success</span> : null}
        {feedback === "error" ? <span className="sr-only">Failed</span> : null}
      </span>
    </button>
  );
});

export function Spinner({ size = 20, className = "" }: { size?: number; className?: string }) {
  return (
    <span
      role="status"
      aria-label="Loading"
      style={{ width: size, height: size }}
      className={`ds-spinner inline-block animate-spin rounded-full border-2 border-current border-t-transparent ${className}`}
    />
  );
}
