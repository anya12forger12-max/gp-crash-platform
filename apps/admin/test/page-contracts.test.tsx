// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import {
  AuditPage,
  BundlesPage,
  ConfigPage,
  ExposurePage,
  RiskFlagsPage,
} from "../src/pages/pages.js";

/**
 * Each admin list page used `r.items` even though admin-risk publishes a
 * named field (or a config object). A correct API client therefore fed the
 * page `undefined`, leaving it on a skeleton with no error. These tests pin
 * the real server envelopes so a future rename cannot silently recur.
 */
const mocks = vi.hoisted(() => ({ adminApi: vi.fn() }));

vi.mock("../src/api.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api.js")>("../src/api.js");
  return { ...actual, adminApi: mocks.adminApi };
});

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("admin pages consume the server response fields", () => {
  it("reads exposure totals from the exposure envelope", async () => {
    mocks.adminApi.mockResolvedValue({
      roundId: "round-1",
      totalExposure: "12.50000000",
      activeBets: 3,
      liveExposure: "9.00000000",
    });
    render(<ExposurePage />);
    expect(await screen.findByText("12.50000000")).toBeTruthy();
    expect(screen.getByText("9.00000000")).toBeTruthy();
  });

  it("reads risk flags from flags", async () => {
    mocks.adminApi.mockResolvedValue({
      flags: [{ id: "flag-1", userId: "u1", type: "abnormal_win", status: "open" }],
    });
    render(<RiskFlagsPage />);
    expect(await screen.findByText("abnormal_win")).toBeTruthy();
  });

  it("turns the config object into editable rows", async () => {
    mocks.adminApi.mockResolvedValue({ config: { "risk.limit": 500 } });
    render(<ConfigPage />);
    expect(await screen.findByText("risk.limit")).toBeTruthy();
    expect(screen.getByText("500")).toBeTruthy();
  });

  it("reads OTA bundles from bundles", async () => {
    mocks.adminApi.mockResolvedValue({ bundles: [{ id: 7, version: "1.2.0", active: true }] });
    render(<BundlesPage />);
    expect(await screen.findByText("v1.2.0")).toBeTruthy();
  });

  it("reads audit history from entries", async () => {
    mocks.adminApi.mockResolvedValue({
      entries: [{ id: "audit-1", adminId: "admin-1", action: "CONFIG_CHANGE", createdAt: "2026-11-26" }],
    });
    render(<AuditPage />);
    expect(await screen.findByText("CONFIG_CHANGE")).toBeTruthy();
  });
});
