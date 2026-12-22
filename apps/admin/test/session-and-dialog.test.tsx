// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConfirmDialog } from "@gp/ui";

import {
  adminApi,
  consumeAdminUnauthorizedNotice,
  setAdminToken,
  setAdminUnauthorized,
} from "../src/api.js";

afterEach(() => {
  cleanup();
  setAdminToken(null);
  setAdminUnauthorized(() => undefined);
  vi.unstubAllGlobals();
});

describe("admin privileged actions", () => {
  it("cannot be dismissed by Escape or backdrop while the action is in flight", () => {
    const close = vi.fn();
    render(
      <ConfirmDialog
        open
        loading
        onClose={close}
        onConfirm={() => undefined}
        title="Approve withdrawal"
        body="This action is written to the audit log."
      />,
    );

    fireEvent.keyDown(window, { key: "Escape" });
    for (const el of screen.getAllByLabelText("Close dialog")) fireEvent.click(el);

    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("revokes local authority and records a notice when a privileged call returns 401", async () => {
    const unauthorized = vi.fn();
    setAdminUnauthorized(unauthorized);
    setAdminToken("expired-token");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Session expired" } }),
      { status: 401, headers: { "content-type": "application/json" } },
    )));

    await expect(adminApi("/v1/admin/withdrawals")).rejects.toThrow(/Session expired/);
    expect(unauthorized).toHaveBeenCalledTimes(1);
    expect(consumeAdminUnauthorizedNotice()).toBe(true);
    // The notice is consumed once, on the login screen's first mount.
    expect(consumeAdminUnauthorizedNotice()).toBe(false);
  });

  it("does not treat a rejected login (no token yet) as an expired session", async () => {
    const unauthorized = vi.fn();
    setAdminUnauthorized(unauthorized);
    setAdminToken(null);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ error: { code: "INVALID_CREDENTIALS", message: "Bad login" } }),
      { status: 401, headers: { "content-type": "application/json" } },
    )));

    await expect(adminApi("/v1/admin/auth/login", { method: "POST" })).rejects.toThrow(/Bad login/);
    expect(unauthorized).not.toHaveBeenCalled();
    expect(consumeAdminUnauthorizedNotice()).toBe(false);
  });
});
