// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";

import {
  isExpectedReferralDeepLink,
  referralDeepLink,
} from "../src/features/referral/referral-capture.js";
import { ReferralScreen } from "../src/features/referral/referral-screen.js";
import { api } from "../src/features/helpers.js";
import { sessionReducer } from "../src/app/store.js";

vi.mock("../src/features/helpers.js", () => ({ api: vi.fn() }));
const apiMock = api as unknown as ReturnType<typeof vi.fn>;

function renderScreen() {
  return render(
    <Provider store={configureStore({ reducer: { session: sessionReducer } })}>
      <ReferralScreen />
    </Provider>,
  );
}

describe("referral deep-link builder", () => {
  it("accepts only the exact app://r/<code> shape", () => {
    expect(referralDeepLink("alice")).toBe("app://r/ALICE");
    expect(isExpectedReferralDeepLink("app://r/ALICE", "alice")).toBe(true);
    expect(isExpectedReferralDeepLink("app://r/ALICE?next=https://evil.test", "ALICE")).toBe(false);
    expect(isExpectedReferralDeepLink("javascript:alert(1)", "ALICE")).toBe(false);
    expect(isExpectedReferralDeepLink("app://r/ALICE", "bad code")).toBe(false);
    expect(referralDeepLink("app://r/ALICE")).toBeNull();
    expect(referralDeepLink("AB")).toBeNull();
    expect(referralDeepLink("X".repeat(17))).toBeNull();
  });
});

describe("referral screen Open app button", () => {
  let open: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    open = vi.spyOn(window, "open").mockReturnValue(null);
    apiMock.mockImplementation(async (path: string) =>
      path.includes("code")
        ? {
            code: "ALICE",
            link: "https://app.example.test/r/ALICE",
            deepLink: "javascript:alert(document.domain)",
          }
        : { tiers: [], totalEarned: "0", pendingClaim: "0" },
    );
  });

  afterEach(() => {
    open.mockRestore();
    cleanup();
  });

  it("reconstructs the link locally instead of trusting the API's deepLink", async () => {
    renderScreen();
    const button = await screen.findByRole("button", { name: /open app/i });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    fireEvent.click(button);

    expect(open).toHaveBeenCalledWith("app://r/ALICE", "_self");
    expect(open).not.toHaveBeenCalledWith("javascript:alert(document.domain)", "_self");
  });

  it("disables the button when the API returns a code that is not a valid code", async () => {
    apiMock.mockImplementation(async (path: string) =>
      path.includes("code")
        ? {
            code: "https://evil.test/steal",
            link: "https://app.example.test/r/ALICE",
            deepLink: "https://evil.test/steal",
          }
        : { tiers: [], totalEarned: "0", pendingClaim: "0" },
    );
    renderScreen();
    const button = await screen.findByRole("button", { name: /open app/i });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(open).not.toHaveBeenCalled();
  });
});
