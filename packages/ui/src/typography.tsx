import type { HTMLAttributes, ReactNode } from "react";
import { Icon, type IconName } from "./icons.js";

function withClass(base: string, className?: string): string {
  return className ? `${base} ${className}` : base;
}

export type TextProps = HTMLAttributes<HTMLElement> & { children?: ReactNode };

export function DisplayHeading({ className, children, ...rest }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h1 className={withClass("ds-display", className)} {...rest}>
      {children}
    </h1>
  );
}

export function SectionHeadingText({ className, children, ...rest }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2 className={withClass("ds-heading", className)} {...rest}>
      {children}
    </h2>
  );
}

export function BodyText({ className, children, ...rest }: HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p className={withClass("ds-body", className)} {...rest}>
      {children}
    </p>
  );
}

export function MetaLabel({ className, children, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={withClass("ds-meta", className)} {...rest}>
      {children}
    </span>
  );
}

export function NumericDisplay({ className, children, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={withClass("ds-numeric", className)} {...rest}>
      {children}
    </span>
  );
}

/** Monospaced technical readout; does not uppercase identifiers. */
export function TechnicalLabel({ className, style, children, ...rest }: HTMLAttributes<HTMLElement>) {
  return (
    <code
      className={withClass("ds-meta normal-case", className)}
      style={{ fontFamily: "var(--font-mono)", ...style }}
      {...rest}
    >
      {children}
    </code>
  );
}

export type StatusTone = "neutral" | "success" | "warning" | "danger" | "info";

const TONE_COLOR: Record<StatusTone, string> = {
  neutral: "var(--text-muted)",
  success: "var(--success)",
  warning: "var(--warning)",
  danger: "var(--danger)",
  info: "var(--info)",
};

export interface StatusLabelProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: StatusTone;
  icon?: IconName;
}

/** Always renders its text label; colour is supplementary, never the only signal. */
export function StatusLabel({ tone = "neutral", icon, className, style, children, ...rest }: StatusLabelProps) {
  return (
    <span className={withClass("ds-meta", className)} style={{ color: TONE_COLOR[tone], ...style }} {...rest}>
      {icon ? <Icon name={icon} size={14} aria-hidden className="mr-[var(--space-1)]" /> : null}
      {children}
    </span>
  );
}
