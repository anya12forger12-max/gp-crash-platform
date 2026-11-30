// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_IDLE_WARNING_MS,
  ADMIN_IDLE_LOGOUT_MS,
  AdminSessionGuard,
  adminSessionNotice,
} from "../src/pages/pages.js";

const mocks = vi.hoisted(() => ({ adminApi: vi.fn() }));
vi.mock("../src/api.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api.js")>("../src/api.js");
  return { ...actual, adminApi: mocks.adminApi };
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-30T10:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("admin idle and expiry UX", () => {
  it("warns at 28 minutes and signs out at 30 minutes of inactivity", () => {
    expect(adminSessionNotice(Date.now() + ADMIN_IDLE_WARNING_MS - 1, Date.now(), null)).toBeNull();
    expect(adminSessionNotice(Date.now() + ADMIN_IDLE_WARNING_MS, Date.now(), null)).toBe("idle");

    const onLogout = vi.fn();
    render(<AdminSessionGuard expiresAt={null} onLogout={onLogout} />);
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => vi.advanceTimersByTime(ADMIN_IDLE_WARNING_MS + 5_000));
    expect(screen.getByRole("dialog").textContent).toMatch(/28 minutes/i);

    act(() => vi.advanceTimersByTime(ADMIN_IDLE_LOGOUT_MS - ADMIN_IDLE_WARNING_MS));
    expect(onLogout).toHaveBeenCalledWith(expect.stringMatching(/inactivity/i));
  });

  it("shows an absolute-expiry warning before the idle window and offers a validity check", async () => {
    mocks.adminApi.mockResolvedValue({ data: { activeUsers: 0 } });
    const onLogout = vi.fn();
    render(<AdminSessionGuard expiresAt={Date.now() + 60_000} onLogout={onLogout} />);

    act(() => vi.advanceTimersByTime(5_000));
    expect(screen.getByRole("dialog").textContent).toMatch(/expire/i);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /continue session/i }));
      await Promise.resolve();
    });
    expect(mocks.adminApi).toHaveBeenCalledWith("/v1/admin/dashboard");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onLogout).not.toHaveBeenCalled();
  });

  it("signs out locally when the validity check fails", async () => {
    mocks.adminApi.mockRejectedValue(new Error("401"));
    const onLogout = vi.fn();
    render(<AdminSessionGuard expiresAt={Date.now() + 60_000} onLogout={onLogout} />);
    act(() => vi.advanceTimersByTime(5_000));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /continue session/i }));
      await Promise.resolve();
    });
    expect(onLogout).toHaveBeenCalledWith(expect.stringMatching(/no longer valid/i));
  });
});
