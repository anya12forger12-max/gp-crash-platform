import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The legacy `?cert=<JWT>` handoff is still on the wire, but the secret must
 * not outlive the first render in the address bar, history, or browser storage.
 */
const JWT =
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSIsImV4cCI6MTk5OTk5OTk5OX0.c2lnbmF0dXJlLXNhbXBsZS12YWx1ZQ";

function fakeWindow(href: string) {
  const url = new URL(href);
  const location = {
    href: url.href,
    search: url.search,
    pathname: url.pathname,
    hash: url.hash,
  };
  const replaceState = vi.fn((_state: unknown, _title: string, target: string) => {
    const next = new URL(target, location.href);
    location.href = next.href;
    location.search = next.search;
    location.pathname = next.pathname;
    location.hash = next.hash;
  });
  vi.stubGlobal("window", {
    location,
    history: { state: null, replaceState },
  });
  return { location, replaceState };
}

beforeEach(() => {
  vi.resetModules();
  vi.useRealTimers();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function load() {
  return import("./session-token.js");
}

describe("legacy cert handoff", () => {
  it("captures a valid JWT and removes it from the URL before render", async () => {
    const { location, replaceState } = fakeWindow(
      `https://play.example.test/game?cert=${JWT}&round=7#seat`,
    );

    const mod = await load();

    expect(mod.sessionToken()).toBe(JWT);
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(location.search).toBe("?round=7");
    expect(location.href).not.toContain("cert=");
    expect(location.hash).toBe("#seat");
  });

  it("scrubs even a malformed cert and never exposes it as a token", async () => {
    const { location } = fakeWindow("https://play.example.test/game?cert=not-a-jwt&x=1");

    const mod = await load();

    expect(mod.sessionToken()).toBeNull();
    expect(location.href).not.toContain("cert=");
    expect(location.search).toBe("?x=1");
  });

  it("never writes the token to browser storage", async () => {
    fakeWindow(`https://play.example.test/game?cert=${JWT}`);
    const values = new Map<string, string>();
    const storage = {
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => void values.set(k, v),
      removeItem: (k: string) => void values.delete(k),
      clear: () => values.clear(),
      key: () => null,
      length: 0,
    };
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("sessionStorage", storage);

    const mod = await load();

    expect(mod.sessionToken()).toBe(JWT);
    expect(values.size).toBe(0);
  });

  it("drops the in-memory ticket after its short lifetime", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    fakeWindow(`https://play.example.test/game?cert=${JWT}`);

    const mod = await load();
    expect(mod.sessionToken()).toBe(JWT);

    vi.setSystemTime(new Date("2026-01-01T00:16:00Z"));
    expect(mod.sessionToken()).toBeNull();
  });

  it("clears on demand when the player leaves the game", async () => {
    fakeWindow(`https://play.example.test/game?cert=${JWT}`);
    const mod = await load();
    expect(mod.sessionToken()).toBe(JWT);
    mod.clearSessionToken();
    expect(mod.sessionToken()).toBeNull();
  });

  it("is safe to import outside a browser", async () => {
    vi.stubGlobal("window", undefined);
    const mod = await load();
    expect(mod.sessionToken()).toBeNull();
  });
});
