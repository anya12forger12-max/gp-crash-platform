import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { decideRealtime, clearsOwnBets, type LifecycleInput } from "../src/realtime/lifecycle.js";

const authed = (over: Partial<LifecycleInput> = {}): LifecycleInput => ({
  status: "authenticated",
  accessToken: "token-1",
  connected: true,
  socketToken: "token-1",
  ...over,
});

describe("realtime lifecycle", () => {
  it("opens when authenticated with no socket", () => {
    expect(decideRealtime(authed({ connected: false, socketToken: null }))).toEqual({ kind: "open" });
  });

  it("leaves a healthy socket alone", () => {
    expect(decideRealtime(authed())).toEqual({ kind: "none" });
  });

  it("does nothing while anonymous with no socket", () => {
    expect(decideRealtime({ status: "anonymous", accessToken: null, connected: false, socketToken: null }))
      .toEqual({ kind: "none" });
  });

  it("closes a socket left open after logout", () => {
    // what a logout mid-round looks like: the socket must not keep streaming
    expect(decideRealtime({ status: "anonymous", accessToken: null, connected: true, socketToken: "token-1" }))
      .toEqual({ kind: "close" });
  });

  it("closes a socket opened without a token", () => {
    expect(decideRealtime(authed({ accessToken: null }))).toEqual({ kind: "close" });
  });

  it("reopens when the token changed, instead of leaving a stale identity bound", () => {
    // a token refresh underneath us: keeping the old socket means the feed
    // silently freezes once the server starts rejecting that token
    expect(decideRealtime(authed({ accessToken: "token-2", socketToken: "token-1" })))
      .toEqual({ kind: "reopen" });
  });

  it("reopens when authenticated but the socket went away", () => {
    expect(decideRealtime(authed({ connected: false, socketToken: "token-1" }))).toEqual({ kind: "open" });
  });

  it("clears tracked own-bets only when a socket is torn down", () => {
    expect(clearsOwnBets({ kind: "open" })).toBe(false);
    expect(clearsOwnBets({ kind: "none" })).toBe(false);
    expect(clearsOwnBets({ kind: "close" })).toBe(true);
    expect(clearsOwnBets({ kind: "reopen" })).toBe(true);
  });
});

/**
 * Source guard. The provider is the only thing that opens the socket, so if it
 * stops being mounted the tabs render an empty feed with no error anywhere.
 * That regression already happened once: the client shipped fully tested while
 * nothing ever called it. This makes it fail here instead of in a browser.
 */
describe("the provider is actually mounted", () => {
  const read = (rel: string) =>
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", rel), "utf8");

  it("AppProviders renders RealtimeProvider", () => {
    expect(read("app/providers.tsx")).toMatch(/<RealtimeProvider>/);
  });

  it("RealtimeProvider is the component that opens the socket", () => {
    const src = read("realtime/RealtimeProvider.tsx");
    expect(src).toContain("connectRealtime(");
    // and it must be inside the redux Provider to be able to dispatch
    expect(read("app/providers.tsx")).toMatch(/<Provider store=\{store\}>[\s\S]*<RealtimeProvider/);
  });

  it("sends the token in a WebSocket subprotocol, never in the URL", () => {
    // socket.io transmits `auth` as a payload frame AFTER the 101, so the
    // gateway cannot authenticate the upgrade from it. A subprotocol is a
    // handshake header: the gateway sees it pre-upgrade, but access logs and
    // browser history do not.
    const src = read("realtime/socket.ts");
    expect(src).not.toMatch(/query: \{ token \}/);
    expect(src).toMatch(/protocols: \[`bearer\.\$\{token\}`\]/);
    expect(src).toMatch(/auth: \{ token \}/);
  });

  it("points at the gateway rather than the realtime service by default", () => {
    const src = read("realtime/socket.ts");
    expect(src).toContain("VITE_REALTIME_URL");
    // and the fallback follows VITE_API_URL: an APK built for 10.0.2.2 must
    // not open its socket to the device's own localhost (it did, and the crash
    // screen reported "Not connected" on the emulator)
    expect(src).toContain("VITE_API_URL");
    // Without VITE_API_URL the socket follows the origin that served the
    // bundle (the platform edge or the Vite dev proxy), not a hardcoded
    // localhost that only exists on the developer's machine. The literal
    // localhost remains only as the non-browser fallback.
    expect(src).toMatch(/window\.location\.origin\s*:\s*"http:\/\/localhost:8080"/);
  });

  it("treats empty VITE_REALTIME_* values as unset, not as socket overrides", () => {
    // ota.yml/android.yml pass repository variables straight into Vite. GitHub
    // expands an unset variable to "", and `??` would happily bake that empty
    // string into the bundle, producing a socket URL with no host. The optional
    // overrides must fall back when empty as well as when absent.
    const src = read("realtime/socket.ts");
    expect(src).toMatch(/VITE_REALTIME_URL as string \| undefined\) \|\| defaultRealtimeUrl/);
    expect(src).toMatch(/VITE_REALTIME_PATH as string \| undefined\) \|\| "\/ws"/);
  });

  it("only the provider calls connectRealtime", () => {
    // a screen opening its own socket would duplicate the feed and leave a
    // second authenticated connection behind on navigation
    const crash = read("features/crash/crash-screen.tsx");
    expect(crash).not.toContain("connectRealtime");
  });
});
