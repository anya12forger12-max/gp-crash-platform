// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter } from "react-router-dom";

import { SettingsScreen } from "../src/features/settings/settings-screen.js";
import { sessionReducer } from "../src/app/store.js";

/** A rejected Preferences write used to surface as an unhandled promise rejection. */
const mocks = vi.hoisted(() => ({ saveApiBase: vi.fn() }));

vi.mock("../src/api/config.js", () => ({
  getApiBase: () => "https://gateway.example.test",
  saveApiBase: mocks.saveApiBase,
}));

vi.mock("../src/features/settings/theme-settings.js", () => ({
  ThemeSettings: () => null,
  MultiplierLegend: () => null,
}));

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

function renderSettings() {
  const store = configureStore({ reducer: { session: sessionReducer } });
  return render(
    <MemoryRouter>
      <Provider store={store}>
        <SettingsScreen />
      </Provider>
    </MemoryRouter>,
  );
}

describe("gateway save errors", () => {
  it("shows a rejected storage write instead of throwing from the click handler", async () => {
    mocks.saveApiBase.mockRejectedValueOnce(new Error("storage full"));
    renderSettings();

    fireEvent.click(screen.getByRole("button", { name: /save and reconnect/i }));
    expect((await screen.findByRole("alert")).textContent).toContain("Could not save the gateway: storage full");
  });

  it("explains an invalid origin without reloading", async () => {
    mocks.saveApiBase.mockResolvedValueOnce(false);
    renderSettings();

    fireEvent.click(screen.getByRole("button", { name: /save and reconnect/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/full https:\/\//);
  });
});
