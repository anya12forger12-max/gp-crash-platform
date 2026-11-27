import { useCallback, useEffect, useRef, useState } from "react";

export type AsyncStatus = "idle" | "loading" | "success" | "error";

/**
 * One busy / success / error state machine for real async actions.
 *
 * Shared by player and admin controls so a button can never stay stuck in a
 * loading state, and so success/error feedback has the same contract everywhere.
 * It owns no data: the caller supplies the action and may read the outcome.
 */
export function useAsyncAction(resetAfterMs = 2400) {
  const [status, setStatus] = useState<AsyncStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const timer = useRef<number | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const settle = useCallback((next: AsyncStatus) => {
    if (!mounted.current) return;
    setStatus(next);
    clearTimer();
    if (next === "success" || next === "error") {
      timer.current = window.setTimeout(() => {
        if (!mounted.current) return;
        setStatus("idle");
        setError(null);
        timer.current = null;
      }, resetAfterMs);
    }
  }, [clearTimer, resetAfterMs]);

  const run = useCallback(async (action: () => Promise<void> | void): Promise<boolean> => {
    // A ref guard also blocks two calls made before React commits the loading state.
    if (!mounted.current || inFlight.current) return false;
    inFlight.current = true;
    setStatus("loading");
    setError(null);
    try {
      await action();
      settle("success");
      return true;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "The action could not be completed.";
      if (mounted.current) setError(message);
      settle("error");
      return false;
    } finally {
      inFlight.current = false;
    }
  }, [settle]);

  const reset = useCallback(() => {
    clearTimer();
    if (mounted.current) {
      setStatus("idle");
      setError(null);
    }
  }, [clearTimer]);

  return {
    status,
    error,
    run,
    reset,
    isBusy: status === "loading",
    /** Spread on the control that owns the action. */
    statusProps: {
      "aria-busy": status === "loading",
      "data-status": status === "success" || status === "error" ? status : undefined,
    } as const,
  };
}
