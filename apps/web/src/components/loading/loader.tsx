import { Skeleton } from "@gp/ui";
import { skeletonForPath, type SkeletonKind } from "../../app/environments.js";

export type LoaderVariant =
  | "app"
  | "dashboard"
  | "game"
  | "tournament"
  | "profile"
  | "wallet"
  | "social"
  | "nexus"
  | "auth";

const LABELS: Record<LoaderVariant, string> = {
  app: "Initializing Neo-2077",
  dashboard: "Assembling command deck",
  game: "Calibrating game bay",
  tournament: "Opening tournament arena",
  profile: "Loading player record",
  wallet: "Opening vault",
  social: "Connecting community",
  nexus: "Activating NEXUS",
  auth: "Opening access terminal",
};

/**
 * Indeterminate by design. A real percentage is rendered only when a caller
 * passes a measured value — loading duration alone is never turned into fake
 * progress.
 */
export function NeoLoader({
  variant = "app",
  label,
  progress,
  compact = false,
}: {
  variant?: LoaderVariant;
  label?: string;
  progress?: number;
  compact?: boolean;
}) {
  const measured = typeof progress === "number" && Number.isFinite(progress) && progress >= 0 && progress <= 100;
  const value = measured ? Math.round(progress) : null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`neo-loader flex flex-col items-center gap-3 ${compact ? "neo-loader-compact" : "p-6"}`}
      data-variant={variant}
      data-measured={measured ? "true" : "false"}
    >
      <div aria-hidden className="neo-loader-core grid place-items-center">
        <span className="neo-loader-ring" />
        <span className="neo-loader-mark" />
      </div>
      <div className="flex w-full items-center justify-center gap-2">
        <span className="neo-loader-label text-center text-[var(--text-xs)] font-bold uppercase tracking-[0.18em] text-[var(--text-muted)]">
          {label ?? LABELS[variant]}
        </span>
        {value !== null ? (
          <span className="neo-loader-value tabular-nums text-[var(--text-xs)] font-bold text-[var(--accent)]">
            {value}%
          </span>
        ) : null}
      </div>
      {value !== null ? (
        <div
          role="progressbar"
          aria-label={label ?? LABELS[variant]}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={value}
          className="neo-loader-track"
        >
          <span style={{ width: `${value}%` }} />
        </div>
      ) : (
        <div aria-hidden className="neo-loader-track neo-loader-indeterminate">
          <span />
        </div>
      )}
    </div>
  );
}

function Rows({ count, height }: { count: number; height: string }) {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: count }, (_, index) => (
        <Skeleton key={index} className={height} />
      ))}
    </div>
  );
}

function SkeletonFor({ kind }: { kind: SkeletonKind }) {
  switch (kind) {
    case "dashboard":
      return (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="h-32 w-full" />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
          </div>
          <Rows count={4} height="h-14" />
        </div>
      );
    case "game":
      return (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-40 w-full" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <Skeleton className="h-36" />
            <Skeleton className="h-36" />
            <Skeleton className="h-36" />
          </div>
          <Rows count={3} height="h-12" />
        </div>
      );
    case "leaderboard":
      return (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-8 w-40" />
          <Rows count={6} height="h-12" />
        </div>
      );
    case "profile":
      return (
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <Skeleton className="h-14 w-14 rounded-full" />
            <Skeleton className="h-8 w-44" />
          </div>
          <Rows count={5} height="h-12" />
        </div>
      );
    case "wallet":
      return (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-28 w-full" />
          <div className="grid grid-cols-2 gap-2">
            <Skeleton className="h-11" />
            <Skeleton className="h-11" />
          </div>
          <Rows count={5} height="h-14" />
        </div>
      );
    case "tournament":
      return (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-36 w-full" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Skeleton className="h-32" />
            <Skeleton className="h-32" />
          </div>
        </div>
      );
    case "social":
      return (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-10 w-48" />
          <Rows count={5} height="h-20" />
        </div>
      );
    default:
      return <Rows count={5} height="h-16" />;
  }
}

/** Layout-aware Suspense fallback: matches the destination instead of a lone spinner. */
export function RouteSkeleton({ pathname }: { pathname?: string }) {
  const path = pathname ?? globalThis.location?.pathname ?? "/";
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading page"
      className="neo-route-skeleton motion-enter min-h-[60vh] w-full p-4"
      data-skeleton={skeletonForPath(path)}
    >
      <SkeletonFor kind={skeletonForPath(path)} />
    </div>
  );
}
