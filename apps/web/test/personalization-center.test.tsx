// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PersonalizationCenter } from "../src/features/personalization/personalization-center.js";
import { getPersonalizationEngine } from "../src/lib/personalization/personalization-engine.js";

function renderCenter() {
  return render(
    <MemoryRouter>
      <PersonalizationCenter />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  getPersonalizationEngine().resetPreferences();
  localStorage.clear();
  vi.restoreAllMocks();
});

afterEach(() => cleanup());

describe("personalization local preview", () => {
  it("labels itself as local-only and never claims a server sync", () => {
    renderCenter();
    expect(screen.getByText("Local only — not synced")).toBeTruthy();
    expect(screen.getByRole("heading", { name: /PERSONALIZATION CENTER · LOCAL PREVIEW/ })).toBeTruthy();
    expect(screen.getByText(/makes no personalization service call/)).toBeTruthy();
  });

  it("stores choices under the preview key, not the synced preference key", () => {
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "high" }));

    const preview = JSON.parse(localStorage.getItem("gp:personalization") ?? "{}");
    expect(preview.preferences.themeIntensity).toBe("high");
    expect(localStorage.getItem("gp.preferences")).toBeNull();
  });

  it("requires confirmation before clearing the local choices", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "high" }));
    fireEvent.click(screen.getByRole("button", { name: /Reset All Personalization Settings/i }));

    expect(confirm).toHaveBeenCalledOnce();
    const preview = JSON.parse(localStorage.getItem("gp:personalization") ?? "{}");
    expect(preview.preferences.themeIntensity).toBe("high");
  });
});
