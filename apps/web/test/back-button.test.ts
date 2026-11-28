import { describe, expect, it } from "vitest";
import { DOUBLE_BACK_WINDOW_MS, resolveBackAction, type BackState } from "../src/lib/back-button.js";

const home: BackState = {
  commandOpen: false,
  notificationsOpen: false,
  drawerOpen: false,
  path: "/",
  historyIndex: 0,
};

describe("Android hardware back priority", () => {
  it("closes the command bar before any other surface", () => {
    expect(resolveBackAction({ ...home, commandOpen: true, drawerOpen: true }, 1000, 0).action).toBe("close-command");
  });

  it("closes notifications before the drawer", () => {
    expect(resolveBackAction({ ...home, notificationsOpen: true, drawerOpen: true }, 1000, 0).action).toBe("close-notifications");
  });

  it("closes the drawer before navigating", () => {
    expect(resolveBackAction({ ...home, drawerOpen: true, historyIndex: 3 }, 1000, 0).action).toBe("close-drawer");
  });

  it("walks browser history when there is somewhere to go back to", () => {
    expect(resolveBackAction({ ...home, path: "/wallet", historyIndex: 1 }, 1000, 0).action).toBe("back");
  });

  it("returns a deep-linked inner route to Home instead of leaving the app", () => {
    expect(resolveBackAction({ ...home, path: "/wallet" }, 1000, 0).action).toBe("home");
  });

  it("asks once on Home, then exits only on a second press inside the window", () => {
    const first = resolveBackAction(home, 10_000, 0);
    expect(first.action).toBe("exit-confirm");
    expect(first.lastHomePressAt).toBe(10_000);

    const second = resolveBackAction(home, 10_000 + DOUBLE_BACK_WINDOW_MS - 1, first.lastHomePressAt);
    expect(second.action).toBe("exit");

    const late = resolveBackAction(home, 10_000 + DOUBLE_BACK_WINDOW_MS, first.lastHomePressAt);
    expect(late.action).toBe("exit-confirm");
  });
});
