import type { ReactNode } from "react";
import { HolographicPanel, type HologramTone } from "./holographic-panel.js";

export interface SpatialDashboardWidgetProps {
  title: string;
  eyebrow?: string;
  action?: ReactNode;
  footer?: ReactNode;
  tone?: HologramTone;
  titleAs?: "h2" | "h3";
  className?: string;
  children?: ReactNode;
}

/** A consistent command-centre card with an uncluttered hierarchy. */
export function SpatialDashboardWidget({
  title,
  eyebrow,
  action,
  footer,
  tone = "cyan",
  titleAs: Heading = "h2",
  className = "",
  children,
}: SpatialDashboardWidgetProps) {
  return (
    <HolographicPanel tone={tone} className={`spatial-widget ${className}`.trim()}>
      <div className="spatial-widget__head">
        <div className="min-w-0">
          {eyebrow ? <p className="spatial-widget__eyebrow">{eyebrow}</p> : null}
          <Heading className="spatial-widget__title">{title}</Heading>
        </div>
        {action ? <div className="spatial-widget__action">{action}</div> : null}
      </div>
      <div className="spatial-widget__body">{children}</div>
      {footer ? <div className="spatial-widget__footer">{footer}</div> : null}
    </HolographicPanel>
  );
}
