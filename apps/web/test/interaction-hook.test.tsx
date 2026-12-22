// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useAsyncAction } from "@gp/ui";

afterEach(() => {
  vi.useRealTimers();
});

describe("shared interaction states", () => {
  it("runs an action once and exposes busy then success state", async () => {
    vi.useFakeTimers();
    const action = vi.fn(async () => {});
    const { result } = renderHook(() => useAsyncAction(100));

    let outcome: boolean | undefined;
    await act(async () => { outcome = await result.current.run(action); });
    expect(outcome).toBe(true);
    expect(action).toHaveBeenCalledOnce();
    expect(result.current.status).toBe("success");
    expect(result.current.statusProps["data-status"]).toBe("success");

    act(() => { vi.advanceTimersByTime(100); });
    expect(result.current.status).toBe("idle");
  });

  it("reports a real error instead of leaving the control loading", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useAsyncAction(100));
    await act(async () => {
      await result.current.run(() => { throw new Error("Not saved"); });
    });
    expect(result.current.status).toBe("error");
    expect(result.current.error).toBe("Not saved");
    expect(result.current.statusProps["data-status"]).toBe("error");
  });

  it("ignores a second submit while the first is pending", async () => {
    const action = vi.fn(async () => {});
    const { result } = renderHook(() => useAsyncAction(100));
    await act(async () => {
      const first = result.current.run(action);
      const second = result.current.run(action);
      await Promise.all([first, second]);
    });
    expect(action).toHaveBeenCalledOnce();
  });
});
