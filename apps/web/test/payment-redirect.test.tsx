// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { isAllowedPaymentRedirect } from "../src/features/wallet/payment-redirect.js";
import { FiatDepositScreen } from "../src/features/wallet/payments-screens.js";
import { endpoints } from "../src/api/client.js";

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return {
    ...actual,
    endpoints: { ...actual.endpoints, depositFiat: vi.fn() },
  };
});

const depositFiat = endpoints.depositFiat as unknown as ReturnType<typeof vi.fn>;
const PAYMENT_ID = "b7b2f8b0-1f0e-4f6b-9c9f-5e2a3a0d1234";
const goodUrl = `https://pay.p2p.example/checkout/${PAYMENT_ID}`;

describe("payment redirect allowlist", () => {
  it("accepts only exact HTTPS checkout URLs for the expected hosts", () => {
    expect(isAllowedPaymentRedirect(goodUrl, "p2p")).toBe(true);
    expect(isAllowedPaymentRedirect(`https://pay.upi.example/checkout/${PAYMENT_ID}`, "upi")).toBe(true);
  });

  it("rejects lookalike hosts, plaintext, userinfo, ports, queries and odd paths", () => {
    const bad = [
      `https://pay.p2p.example.evil.test/checkout/${PAYMENT_ID}`,
      `https://evil.test/?next=${encodeURIComponent(goodUrl)}`,
      `http://pay.p2p.example/checkout/${PAYMENT_ID}`,
      `https://user@pay.p2p.example/checkout/${PAYMENT_ID}`,
      `https://pay.p2p.example:8443/checkout/${PAYMENT_ID}`,
      `https://pay.p2p.example/checkout/${PAYMENT_ID}?token=abc`,
      `https://pay.p2p.example/checkout/${PAYMENT_ID}#fragment`,
      "https://pay.p2p.example/other",
      "not a url",
    ];
    for (const url of bad) expect(isAllowedPaymentRedirect(url)).toBe(false);
    // a redirect for a different provider than the one selected is also refused
    expect(isAllowedPaymentRedirect(`https://pay.upi.example/checkout/${PAYMENT_ID}`, "p2p")).toBe(false);
  });
});

describe("fiat deposit screen", () => {
  let open: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    depositFiat.mockResolvedValue({ paymentId: PAYMENT_ID, redirectUrl: goodUrl });
    open = vi.spyOn(window, "open").mockReturnValue(null);
  });

  afterEach(() => {
    open.mockRestore();
    cleanup();
  });

  it("opens an allowlisted redirect with noopener,noreferrer", async () => {
    render(
      <MemoryRouter>
        <FiatDepositScreen />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: /continue to provider/i }));

    await waitFor(() =>
      expect(open).toHaveBeenCalledWith(goodUrl, "_blank", "noopener,noreferrer"),
    );
  });

  it("never opens an untrusted URL supplied by the API", async () => {
    depositFiat.mockResolvedValue({
      paymentId: PAYMENT_ID,
      redirectUrl: `https://pay.p2p.example.evil.test/checkout/${PAYMENT_ID}`,
    });
    render(
      <MemoryRouter>
        <FiatDepositScreen />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: /continue to provider/i }));

    await waitFor(() => expect(screen.getByText(/unsafe redirect URL/i)).toBeTruthy());
    expect(open).not.toHaveBeenCalled();
  });
});
