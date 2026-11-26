import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CURSOR_SETTING_EVENT,
  getCursorEnabled,
  setCursorEnabled,
} from "../src/cursor-setting.js";

describe("custom cursor setting", () => {
  const store = new Map<string, string>();
  const events: string[] = [];

  beforeEach(() => {
    store.clear();
    events.length = 0;
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
      },
      dispatchEvent: (event: Event) => {
        events.push(event.type);
      },
    });
  });

  it("is on by default", () => {
    expect(getCursorEnabled()).toBe(true);
  });

  it("persists a disabled choice and notifies mounted cursors", () => {
    setCursorEnabled(false);
    expect(getCursorEnabled()).toBe(false);
    expect(events).toContain(CURSOR_SETTING_EVENT);
  });

  it("can be re-enabled", () => {
    setCursorEnabled(false);
    setCursorEnabled(true);
    expect(getCursorEnabled()).toBe(true);
  });
});
