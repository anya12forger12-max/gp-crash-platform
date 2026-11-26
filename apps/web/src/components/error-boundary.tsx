import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";

/**
 * Last line of defence for render-time exceptions. The app handles its data
 * errors inline (ErrorState / role="alert"); this boundary is only for a bug
 * that would otherwise leave a blank white WebView with no way back.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Unhandled UI error", error, info.componentStack);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="app-atmosphere relative min-h-full" role="alert">
        <div className="relative z-10 mx-auto flex min-h-full max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
          <span aria-hidden className="grid h-16 w-16 place-items-center rounded-2xl bg-[color-mix(in_srgb,var(--danger)_16%,transparent)] text-[var(--danger)] ring-1 ring-[color-mix(in_srgb,var(--danger)_32%,transparent)]">
            <AlertTriangle size={30} strokeWidth={1.7} />
          </span>
          <h1 className="font-display text-[var(--text-xl)] font-extrabold">Something went wrong</h1>
          <p className="text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
            The screen could not be shown. Your funds and bets are safe — reload to continue.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="min-h-11 rounded-[var(--radius-input)] bg-brand px-5 font-display font-bold text-white shadow-glow"
          >
            Reload app
          </button>
        </div>
      </div>
    );
  }
}
