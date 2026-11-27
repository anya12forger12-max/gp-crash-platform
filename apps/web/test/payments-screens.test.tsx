// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";

import {
  CryptoDepositScreen,
  FiatDepositScreen,
  WithdrawScreen,
  PaymentStatusScreen,
} from "../src/features/wallet/payments-screens.js";
import { endpoints } from "../src/api/client.js";
import { connectivityChanged, sessionReducer } from "../src/app/store.js";

/**
 * Money actions must fail closed: offline screens disable the action and never
 * fire a request, and an error Retry repeats the exact original request. The
 * status poller is cancellable, stops on a terminal status and resumes from the
 * id currently on screen rather than a captured one.
 */

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return {
    ...actual,
    endpoints: {
      ...actual.endpoints,
      depositCrypto: vi.fn(),
      depositFiat: vi.fn(),
      createWithdrawal: vi.fn(),
      paymentStatus: vi.fn(),
    },
  };
});

const depositCrypto = endpoints.depositCrypto as unknown as ReturnType<typeof vi.fn>;
const depositFiat = endpoints.depositFiat as unknown as ReturnType<typeof vi.fn>;
const createWithdrawal = endpoints.createWithdrawal as unknown as ReturnType<typeof vi.fn>;
const paymentStatus = endpoints.paymentStatus as unknown as ReturnType<typeof vi.fn>;

function makeStore(online: boolean) {
  const store = configureStore({ reducer: { session: sessionReducer } });
  store.dispatch(connectivityChanged(online));
  return store;
}

function wrap(element: React.ReactNode, store: ReturnType<typeof makeStore>, path: string) {
  return (
    <Provider store={store}>
      <MemoryRouter key={path} initialEntries={[path]}>{element}</MemoryRouter>
    </Provider>
  );
}

function renderAt(element: React.ReactNode, online = true, path = "/wallet") {
  const store = makeStore(online);
  return { store, ...render(wrap(element, store, path)) };
}

function payment(over: Partial<{ id: string; status: string; amount: string }> = {}) {
  return {
    id: over.id ?? "pay-1",
    direction: "deposit",
    method: "crypto",
    currency: "USDT",
    amount: over.amount ?? "100.00000000",
    status: over.status ?? "pending",
    provider: "crypto",
    confirmations: 1,
    createdAt: "2026-11-26T12:00:00.000Z",
    updatedAt: "2026-11-26T12:00:00.000Z",
  };
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  depositCrypto.mockResolvedValue({
    paymentId: "pay-1",
    address: "T-address",
    qrData: "T-address",
    requiredConfirmations: 3,
    expiresInSeconds: 900,
  });
  depositFiat.mockResolvedValue({ paymentId: "pay-2", redirectUrl: "https://provider.test" });
  createWithdrawal.mockResolvedValue({
    paymentId: "pay-3",
    status: "awaiting_approval",
    requiresApproval: true,
  });
  paymentStatus.mockResolvedValue(payment());
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("money actions while offline", () => {
  it("disables the crypto deposit request and reports why", async () => {
    const { store } = renderAt(<CryptoDepositScreen />, false);
    expect(screen.getByTestId("offline-message").textContent).toMatch(/offline/i);
    const button = screen.getByTestId("crypto-deposit-submit") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(depositCrypto).not.toHaveBeenCalled();

    store.dispatch(connectivityChanged(true));
    await waitFor(() => expect((screen.getByTestId("crypto-deposit-submit") as HTMLButtonElement).disabled).toBe(false));
  });

  it("does not open a fiat deposit or create a payment offline", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    renderAt(<FiatDepositScreen />, false);
    const button = screen.getByTestId("fiat-deposit-submit") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(depositFiat).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it("disables withdrawal review and confirmation offline", async () => {
    const { store } = renderAt(<WithdrawScreen />, false);
    fireEvent.change(screen.getByLabelText("Destination"), { target: { value: "T-destination" } });
    const review = screen.getByTestId("withdraw-review") as HTMLButtonElement;
    expect(review.disabled).toBe(true);
    fireEvent.click(review);
    expect(screen.queryByTestId("withdraw-confirm")).toBeNull();
    expect(createWithdrawal).not.toHaveBeenCalled();

    store.dispatch(connectivityChanged(true));
    await waitFor(() => expect((screen.getByTestId("withdraw-review") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("withdraw-review"));
    store.dispatch(connectivityChanged(false));
    await waitFor(() => expect((screen.getByTestId("withdraw-confirm") as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(screen.getByTestId("withdraw-confirm"));
    expect(createWithdrawal).not.toHaveBeenCalled();
  });
});

describe("withdrawal submission", () => {
  it("sends the exact endpoint payload and resubmits it on Retry", async () => {
    createWithdrawal.mockRejectedValueOnce(new Error("gateway timeout"));
    renderAt(<WithdrawScreen />);
    fireEvent.change(screen.getByLabelText("Destination"), { target: { value: "T-destination" } });
    fireEvent.click(screen.getByTestId("withdraw-review"));
    fireEvent.click(screen.getByTestId("withdraw-confirm"));

    const expected = {
      method: "crypto",
      amount: "10",
      destination: { address: "T-destination" },
      idempotencyKey: expect.any(String),
    };
    await waitFor(() => expect(createWithdrawal).toHaveBeenCalledWith(expected));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/gateway timeout/i);

    // Editing the form after a failure must not change what Retry submits.
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "999" } });
    fireEvent.change(screen.getByLabelText("Destination"), { target: { value: "other" } });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(createWithdrawal).toHaveBeenCalledTimes(2));
    expect(createWithdrawal).toHaveBeenNthCalledWith(2, expected);
    // Retry must reuse the caller-owned key; a fresh one would debit twice.
    expect(createWithdrawal.mock.calls[1]![0].idempotencyKey).toBe(
      createWithdrawal.mock.calls[0]![0].idempotencyKey,
    );
  });
});

describe("payment status polling", () => {
  it("stops on a terminal status and exposes a paused state with Retry", async () => {
    paymentStatus.mockResolvedValue(payment({ status: "completed" }));
    renderAt(<PaymentStatusScreen />, true, "/payments/pay-1");
    await waitFor(() => expect(screen.getByTestId("polling-paused")).toBeTruthy());
    expect(screen.getByText("completed")).toBeTruthy();
    expect(paymentStatus).toHaveBeenCalledTimes(1);
    expect(paymentStatus).toHaveBeenCalledWith("pay-1");

    fireEvent.click(screen.getByTestId("payment-retry"));
    await waitFor(() => expect(paymentStatus).toHaveBeenCalledTimes(2));
    expect(paymentStatus).toHaveBeenNthCalledWith(2, "pay-1");
  });

  it("pauses while offline and resumes when the connection returns", async () => {
    const { store } = renderAt(<PaymentStatusScreen />, false, "/payments/pay-1");
    await flush();
    expect(paymentStatus).not.toHaveBeenCalled();
    expect(screen.getByTestId("polling-paused").textContent).toMatch(/offline/i);
    expect((screen.getByTestId("payment-retry") as HTMLButtonElement).disabled).toBe(true);

    store.dispatch(connectivityChanged(true));
    await waitFor(() => expect(paymentStatus).toHaveBeenCalledWith("pay-1"));
  });

  it("clears timers on unmount and when a status becomes terminal", async () => {
    vi.useFakeTimers();
    paymentStatus
      .mockResolvedValueOnce(payment({ status: "pending" }))
      .mockResolvedValueOnce(payment({ status: "completed" }));
    const view = renderAt(<PaymentStatusScreen />, true, "/payments/pay-1");
    await flush();
    expect(paymentStatus).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(paymentStatus).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    expect(screen.getByTestId("polling-paused")).toBeTruthy();

    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not let an interrupted response overwrite the current payment", async () => {
    let resolveOld: ((value: ReturnType<typeof payment>) => void) | null = null;
    paymentStatus
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockResolvedValueOnce(payment({ id: "pay-2", status: "completed", amount: "200.00000000" }));

    const store = makeStore(true);
    const { rerender } = render(
      wrap(<PaymentStatusScreen />, store, "/payments/pay-1"),
    );
    await flush();
    expect(paymentStatus).toHaveBeenCalledWith("pay-1");

    rerender(wrap(<PaymentStatusScreen />, store, "/payments/pay-2"));
    await flush();
    expect(paymentStatus).toHaveBeenCalledWith("pay-2");

    await act(async () => {
      resolveOld?.(payment({ id: "pay-1", status: "completed" }));
      await Promise.resolve();
    });
    expect(screen.getByText("200.00000000 USDT")).toBeTruthy();
  });
});
