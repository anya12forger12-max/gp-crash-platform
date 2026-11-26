// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { endpoints } from "../src/api/client.js";
import { balanceUpdated, sessionEstablished, sessionReducer } from "../src/app/store.js";
import { WalletScreen } from "../src/features/wallet/wallet-screen.js";

/**
 * The transaction list must not trap a failed request behind a permanent
 * loading state. `AsyncState` renders loading before error, so keeping the
 * list null after a rejection hid the message and the Retry button.
 */

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return {
    ...actual,
    endpoints: { ...actual.endpoints, balance: vi.fn(), transactions: vi.fn() },
  };
});

const balance = endpoints.balance as unknown as ReturnType<typeof vi.fn>;
const transactions = endpoints.transactions as unknown as ReturnType<typeof vi.fn>;

function renderPage() {
  const store = configureStore({ reducer: { session: sessionReducer } });
  store.dispatch(
    sessionEstablished({
      user: { id: "user-1", username: "player", role: "player" },
      accessToken: "token",
    }),
  );
  store.dispatch(balanceUpdated("1000.00000000"));
  return render(
    <Provider store={store}>
      <MemoryRouter>
        <WalletScreen />
      </MemoryRouter>
    </Provider>,
  );
}

beforeEach(() => {
  transactions.mockReset();
  balance.mockReset();
  balance.mockResolvedValue({ balance: "1000.00000000", currency: "USD" });
});

afterEach(cleanup);

describe("wallet transaction failures", () => {
  it("shows the error and lets the player retry", async () => {
    transactions.mockRejectedValueOnce(new Error("Backend unavailable"));
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: "transactions" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Backend unavailable");
    });
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();

    transactions.mockResolvedValueOnce({
      items: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          type: "demo_credit",
          amount: "10.00000000",
          balanceAfter: "1010.00000000",
          createdAt: "2026-11-26T00:00:00.000Z",
        },
      ],
      nextCursor: null,
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(screen.getByText("demo credit")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(transactions).toHaveBeenCalledTimes(2);
  });

  it("refreshes the spendable balance when the wallet opens", async () => {
    balance.mockResolvedValueOnce({ balance: "2500.00000000", currency: "USD" });
    renderPage();

    await waitFor(() => expect(balance).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText(/2,500\.00000000/)).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
