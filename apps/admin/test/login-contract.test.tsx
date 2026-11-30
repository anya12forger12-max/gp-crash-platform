// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adminReducer } from "../src/admin-store.js";
import { AdminLogin } from "../src/pages/pages.js";

/**
 * admin-risk already answers login with a nested `admin` identity and a token
 * TTL. The console was still reading a flat `{ adminId, role }` shape, so a
 * correct server response produced `undefined` identity fields and a session
 * that looked signed out behind the scenes.
 */
const mocks = vi.hoisted(() => ({ adminApi: vi.fn(), setAdminToken: vi.fn() }));

vi.mock("../src/api.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api.js")>("../src/api.js");
  return { ...actual, adminApi: mocks.adminApi, setAdminToken: mocks.setAdminToken };
});

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("admin login response contract", () => {
  it("stores the nested admin identity and absolute expiry returned by admin-risk", async () => {
    mocks.adminApi.mockResolvedValue({
      token: "admin-token",
      tokenType: "Bearer",
      expiresInMs: 900_000,
      admin: { id: "admin-1", email: "operator@example.com", role: "superadmin" },
    });
    const store = configureStore({ reducer: { admin: adminReducer } });
    render(
      <Provider store={store}>
        <MemoryRouter>
          <AdminLogin />
        </MemoryRouter>
      </Provider>,
    );

    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "operator@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct horse" } });
    fireEvent.change(screen.getByLabelText("6-digit TOTP"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => expect(mocks.adminApi).toHaveBeenCalledWith(
      "/v1/admin/auth/login",
      { method: "POST", body: { email: "operator@example.com", password: "correct horse", totp: "123456" } },
    ));
    expect(mocks.setAdminToken).toHaveBeenCalledWith("admin-token");
    expect(store.getState().admin).toMatchObject({
      token: "admin-token",
      adminId: "admin-1",
      email: "operator@example.com",
      role: "superadmin",
    });
    expect(store.getState().admin.expiresAt).toBeGreaterThan(Date.now());
  });
});
