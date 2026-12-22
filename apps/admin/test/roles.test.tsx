// @vitest-environment jsdom
import { afterEach, describe, it, expect } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { can, ADMIN_PAGES } from "../src/api.js";
import { adminStore, login, logout } from "../src/admin-store.js";
import { Gate } from "../src/route-guard.js";

afterEach(() => {
  adminStore.dispatch(logout());
  cleanup();
});

describe("admin role matrix", () => {
  it("hides exposure from support", () => {
    expect(can(["risk", "superadmin"], "support")).toBe(false);
  });
  it("lets finance approve withdrawals but not config", () => {
    expect(can(["finance", "superadmin"], "finance")).toBe(true);
    expect(can(["superadmin"], "finance")).toBe(false);
  });
  it("denies when signed out", () => {
    expect(can(["superadmin"], null)).toBe(false);
  });
  it("maps every rendered route to a permission", () => {
    const paths = ["/", "/exposure", "/withdrawals", "/risk", "/users", "/support", "/config", "/bundles", "/audit", "/personalization-analytics"];
    expect(ADMIN_PAGES.map((p) => p.path)).toEqual(paths);
    for (const page of ADMIN_PAGES) expect(page.roles.length).toBeGreaterThan(0);
  });
});

describe("admin route guard", () => {
  it("denies a finance admin who types a superadmin URL", () => {
    adminStore.dispatch(login({ token: "t", adminId: "a", role: "finance" }));
    render(
      <Provider store={adminStore}>
        <MemoryRouter initialEntries={["/config"]}>
          <Routes>
            <Route path="/config" element={<Gate><p>superadmin content</p></Gate>} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByText(/access denied/i)).toBeTruthy();
    expect(screen.queryByText(/superadmin content/i)).toBeNull();
  });

  it("denies finance access to personalization analytics", () => {
    adminStore.dispatch(login({ token: "t", adminId: "a", role: "finance" }));
    render(
      <Provider store={adminStore}>
        <MemoryRouter initialEntries={["/personalization-analytics"]}>
          <Routes>
            <Route path="/personalization-analytics" element={<Gate><p>aggregate data</p></Gate>} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByText(/access denied/i)).toBeTruthy();
    expect(screen.queryByText(/aggregate data/i)).toBeNull();
  });

  it("allows a role that owns the route", () => {
    adminStore.dispatch(login({ token: "t", adminId: "a", role: "finance" }));
    render(
      <Provider store={adminStore}>
        <MemoryRouter initialEntries={["/withdrawals"]}>
          <Routes>
            <Route path="/withdrawals" element={<Gate><p>finance content</p></Gate>} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByText(/finance content/i)).toBeTruthy();
  });

  it("redirects a signed-out operator to login", () => {
    render(
      <Provider store={adminStore}>
        <MemoryRouter initialEntries={["/config"]}>
          <Routes>
            <Route path="/login" element={<p>login page</p>} />
            <Route path="/config" element={<Gate><p>superadmin content</p></Gate>} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByText(/login page/i)).toBeTruthy();
  });
});
