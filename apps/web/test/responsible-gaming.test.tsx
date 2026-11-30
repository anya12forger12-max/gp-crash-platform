// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { ResponsibleGamingScreen } from "../src/features/responsible-gaming/responsible-gaming-screen.js";
import { endpoints } from "../src/api/client.js";

/**
 * The responsible-gambling controls, rendered.
 *
 * The settings screen told players to "set deposit limits" and "take breaks". Neither
 * was possible: `apps/web` referenced none of `/v1/player/limits`,
 * `/v1/player/exclusions` or `/v1/player/attestation`, and there was no navigation
 * entry for them. The service implemented all of it — including the right rule, that
 * a player may only ever *lower* a limit — so the gap was purely that none of it was
 * reachable.
 *
 * The tests that matter most here are the negative ones. A control that fails open is
 * worse than one that is missing: a player who cannot see their limits, and is shown
 * nothing instead, has been told something false about their own exposure.
 */

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return {
    ...actual,
    endpoints: {
      ...actual.endpoints,
      playerLimits: vi.fn(),
      setPlayerLimits: vi.fn(),
      playerExclusions: vi.fn(),
      createSelfExclusion: vi.fn(),
      playerAttestation: vi.fn(),
    },
  };
});

const limits = endpoints.playerLimits as unknown as ReturnType<typeof vi.fn>;
const setLimits = endpoints.setPlayerLimits as unknown as ReturnType<typeof vi.fn>;
const exclusions = endpoints.playerExclusions as unknown as ReturnType<typeof vi.fn>;
const createExclusion = endpoints.createSelfExclusion as unknown as ReturnType<typeof vi.fn>;
const attestation = endpoints.playerAttestation as unknown as ReturnType<typeof vi.fn>;

function renderPage() {
  return render(
    <MemoryRouter>
      <ResponsibleGamingScreen />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.removeItem("gp.rg.reality-check.v1");
  limits.mockResolvedValue({ depositLimit: "100.00000000", lossLimit: "200.00000000", sessionLimitMinutes: 60 });
  exclusions.mockResolvedValue([]);
  attestation.mockResolvedValue(true);
  setLimits.mockResolvedValue({});
  createExclusion.mockResolvedValue({});
});

afterEach(() => cleanup());

describe("responsible-gambling controls", () => {
  it("shows the player's real limits rather than implying none exist", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("current-limits")).toBeTruthy());
    const text = screen.getByTestId("current-limits").textContent ?? "";
    expect(text).toContain("100.00000000");
    expect(text).toContain("200.00000000");
    expect(text).toContain("60 min");
  });

  it("sends only the fields the player filled in", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("deposit-limit")).toBeTruthy());
    fireEvent.change(screen.getByTestId("deposit-limit"), { target: { value: "25.00000000" } });
    fireEvent.change(screen.getByTestId("session-limit"), { target: { value: "30" } });
    fireEvent.click(screen.getByTestId("save-limits"));
    await waitFor(() => expect(setLimits).toHaveBeenCalled());
    // the untouched loss limit must not be sent, or it would be re-sent as whatever the
    // server last returned rather than "leave this alone"
    expect(setLimits).toHaveBeenCalledWith({ depositLimit: "25.00000000", sessionLimitMinutes: 30 });
  });

  it("reports that a limit cannot be raised, because that is the rule", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("save-limits")).toBeTruthy());
    fireEvent.change(screen.getByTestId("deposit-limit"), { target: { value: "25.00000000" } });
    fireEvent.click(screen.getByTestId("save-limits"));
    expect(await screen.findByRole("status")).toHaveProperty("textContent");
    expect(screen.getByRole("status").textContent).toMatch(/only be lowered/i);
  });

  it("surfaces a rejection from the service instead of claiming success", async () => {
    setLimits.mockRejectedValue(new Error("depositLimit exceeds platform default"));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("deposit-limit")).toBeTruthy());
    fireEvent.change(screen.getByTestId("deposit-limit"), { target: { value: "99999.00000000" } });
    fireEvent.click(screen.getByTestId("save-limits"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/exceeds platform default/i);
  });

  it("applies a self-exclusion and then shows it as active", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("exclude-7")).toBeTruthy());
    fireEvent.click(screen.getByTestId("exclude-7"));
    await waitFor(() => expect(createExclusion).toHaveBeenCalledWith(7));

    // and the resulting state is shown, so the player is not left guessing
    exclusions.mockResolvedValue([{ type: "self_exclusion", endsAt: null }]);
    renderPage();
    expect(await screen.findByTestId("exclusion-list")).toBeTruthy();
    expect(screen.getByTestId("exclusion-list").textContent).toMatch(/permanent/i);
  });

  it("says a self-exclusion is permanent before the player commits", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("exclude-1")).toBeTruthy());
    expect(screen.getByText(/cannot be undone from this screen/i)).toBeTruthy();
  });

  it("never shows an empty state when the controls cannot be read", async () => {
    /**
     * The failure that matters. If loading the limits fails and the screen renders as
     * though no limits were set, a player is told something false about their own
     * exposure while believing it.
     */
    limits.mockRejectedValue(new Error("gateway unavailable"));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/gateway unavailable/i);
    expect(screen.queryByTestId("current-limits")).toBeNull();
  });

  it("reports age attestation as unknown rather than as verified", async () => {
    attestation.mockResolvedValue(false);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("current-limits")).toBeTruthy());
    expect(screen.getByText(/not recorded/i)).toBeTruthy();
  });

  it("renders the personal limits the service actually nests under `limits`", async () => {
    limits.mockResolvedValue({
      limits: { depositLimit: "100.00000000", lossLimit: "200.00000000", sessionLimitMinutes: 60 },
      defaults: { depositLimit: "1000.00000000", lossLimit: "2000.00000000", sessionLimitMinutes: 240 },
      netLoss: "12.50000000",
    });
    renderPage();
    const text = (await screen.findByTestId("current-limits")).textContent ?? "";
    expect(text).toContain("100.00000000");
    expect(text).toContain("200.00000000");
    expect(text).toContain("60 min");
    expect(text).not.toContain("platform default");
  });

  it("reads the real attestation statuses instead of a missing verifiedAt field", async () => {
    attestation.mockResolvedValue({
      verified: true,
      ageStatus: "verified",
      kycStatus: "verified",
      ageBand: "adult",
      kycReference: "v-1",
      updatedAt: "2026-11-26T12:00:00.000Z",
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("age-status").textContent).toMatch(/verified/i));
    expect(screen.getByLabelText(/date of birth/i)).toBeTruthy();
    expect(screen.getByLabelText(/daily deposit limit/i)).toBeTruthy();
    expect(screen.getByLabelText(/weekly loss limit/i)).toBeTruthy();
    expect(screen.getByLabelText(/session length/i)).toBeTruthy();
    expect(screen.getByText(/recorded/i)).toBeTruthy();

    attestation.mockResolvedValue({
      verified: false,
      ageStatus: "pending",
      kycStatus: "unverified",
      ageBand: null,
      kycReference: null,
      updatedAt: null,
    });
    renderPage();
    await waitFor(() => expect(screen.getAllByTestId("age-status")[1]?.textContent).toMatch(/pending/i));
  });

  it("labels a timed break as cooling off rather than permanent self-exclusion", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("exclude-7")).toBeTruthy());
    fireEvent.click(screen.getByTestId("exclude-7"));
    await waitFor(() => expect(createExclusion).toHaveBeenCalledWith(7));

    exclusions.mockResolvedValue([{ type: "cooling_off", startsAt: "2026-11-26T12:00:00.000Z", endsAt: "2026-12-03T12:00:00.000Z" }]);
    renderPage();
    expect(await screen.findByText(/cooling off is active/i)).toBeTruthy();
    expect(screen.getByTestId("exclusion-list").textContent).toMatch(/cooling off until 2026-12-03/i);
  });

  it("requires an explicit confirmation before a permanent exclusion is sent", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("exclude-permanent")).toBeTruthy());
    fireEvent.click(screen.getByTestId("exclude-permanent"));

    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(createExclusion).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(createExclusion).toHaveBeenCalledWith());

    exclusions.mockResolvedValue([{ type: "self_exclusion", startsAt: "2026-11-26T12:00:00.000Z", endsAt: null }]);
    renderPage();
    expect(await screen.findByText(/self-exclusion is active/i)).toBeTruthy();
    expect(screen.getByTestId("exclusion-list").textContent).toMatch(/permanent/i);
  });

  it("keeps a timed cooling-off immediate, without a confirmation dialog", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("exclude-1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("exclude-1"));
    await waitFor(() => expect(createExclusion).toHaveBeenCalledWith(1));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("cancels a pending permanent exclusion without calling the endpoint", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("exclude-permanent")).toBeTruthy());
    fireEvent.click(screen.getByTestId("exclude-permanent"));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(createExclusion).not.toHaveBeenCalled();
  });

  it("keeps the reality check opt-in, local and non-enforcing", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("current-limits")).toBeTruthy());
    const toggle = screen.getByRole("switch", { name: "Reality check reminder" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByTestId("reality-check-notice")).toBeNull();

    fireEvent.click(toggle);
    const notice = await screen.findByTestId("reality-check-notice");
    expect(notice.textContent).toContain("60 minutes");
    expect(notice.textContent).toContain("server-enforced");
    expect(window.localStorage.getItem("gp.rg.reality-check.v1")).toBe("on");

    fireEvent.click(toggle);
    expect(screen.queryByTestId("reality-check-notice")).toBeNull();
    expect(window.localStorage.getItem("gp.rg.reality-check.v1")).toBe("off");
    expect(setLimits).not.toHaveBeenCalled();
  });

  it("retries a failed load instead of leaving limits unknown forever", async () => {
    limits.mockRejectedValueOnce(new Error("gateway unavailable"));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/gateway unavailable/i);
    expect(screen.queryByTestId("current-limits")).toBeNull();

    fireEvent.click(screen.getByTestId("load-retry"));
    expect(await screen.findByTestId("current-limits")).toBeTruthy();
    expect(limits).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});