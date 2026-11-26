// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { cleanup, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TournamentsScreen } from "../src/features/social/tournaments-screen.js";
import { endpoints } from "../src/api/client.js";
import { sessionReducer } from "../src/app/store.js";

/**
 * The tournaments service credits prizes to USER_MAIN (withdrawable) and
 * debits entry fees from the same wallet. The social entry point must say so
 * rather than implying demo credit.
 */
vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return {
    ...actual,
    endpoints: {
      ...actual.endpoints,
      tournaments: vi.fn().mockResolvedValue({ items: [] }),
    },
  };
});

afterEach(cleanup);

describe("tournaments disclosure", () => {
  it("labels stakes and prizes as real wallet money, not demo credit", async () => {
    const store = configureStore({ reducer: { session: sessionReducer } });
    render(
      <Provider store={store}>
        <MemoryRouter>
          <TournamentsScreen />
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByText(/Entry fees are charged to your wallet balance/)).toBeTruthy();
    expect(screen.getByText(/withdrawable balance/)).toBeTruthy();
    expect(screen.getByText(/not demo credit/)).toBeTruthy();
    expect(endpoints.tournaments).toHaveBeenCalled();
  });
});
