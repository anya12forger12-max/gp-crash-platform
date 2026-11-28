// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";

import { WithdrawalsPage } from "../src/pages/pages.js";

/**
 * A privileged admin mutation used to close its confirmation dialog and
 * refresh the list before the server had answered. On failure the operator
 * saw a stale "approved" queue and had no error to report. Dynamic ids were
 * also interpolated raw into the path, so an id containing `/` changed the
 * endpoint that was called.
 */
const mocks = vi.hoisted(() => ({ adminApi: vi.fn(), stepUpTotp: vi.fn() }));

vi.mock("../src/api.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api.js")>("../src/api.js");
  return { ...actual, adminApi: mocks.adminApi, stepUpTotp: mocks.stepUpTotp };
});

// The admin-risk service returns { withdrawals }, not a generic { items }.
const pending = {
  withdrawals: [{ id: "w/1", userId: "u1", amount: "10.00000000", method: "upi", status: "pending" }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.stepUpTotp.mockResolvedValue("123456");
  mocks.adminApi.mockImplementation(async (path: string) => {
    if (path.startsWith("/v1/admin/withdrawals?")) return pending;
    return { ok: true };
  });
});
afterEach(cleanup);

async function openApproval() {
  render(<WithdrawalsPage />);
  await screen.findByText("w/1");
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
}

describe("withdrawal approval", () => {
  it("keeps the dialog open and shows the error when the mutation fails", async () => {
    mocks.adminApi.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (opts?.method === "POST") throw new Error("dual control required");
      return pending;
    });

    await openApproval();

    expect((await screen.findByRole("alert")).textContent).toContain("dual control required");
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(mocks.adminApi).toHaveBeenCalledTimes(2); // no success-only refresh
  });

  it("encodes the id, closes on success and refreshes the queue", async () => {
    await openApproval();

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.adminApi).toHaveBeenCalledWith(
      "/v1/admin/withdrawals/w%2F1/approve",
      { method: "POST", headers: { "x-totp": "123456" } },
    );
    await waitFor(() => expect(mocks.adminApi).toHaveBeenCalledTimes(3));
  });
});
