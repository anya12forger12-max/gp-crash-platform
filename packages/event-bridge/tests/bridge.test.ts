import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { afterEach, describe, it, expect } from "vitest";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { EventBridge, type BridgeOptions } from "../src/index";
import { parseAviatorCert, parseCorsOrigins, verifyAviatorToken } from "../src/auth.bridge";
import { mapAviatorState, mapBetToAviator } from "../src/state.adapter";

const JWT_SECRET = "0123456789abcdef0123456789abcdef";
const SERVICE_TOKEN = "0123456789abcdef0123456789";
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";

type ClientOptions = NonNullable<Parameters<typeof connect>[1]>;
const activeSockets: ClientSocket[] = [];
let activeServer: ReturnType<typeof createServer> | null = null;

afterEach(async () => {
  for (const socket of activeSockets.splice(0)) socket.disconnect();
  if (activeServer) {
    await new Promise<void>((resolve) => activeServer!.close(() => resolve()));
    activeServer = null;
  }
});

function signAccess(
  claims: Record<string, unknown>,
  secret = JWT_SECRET,
  header: Record<string, unknown> = { alg: "HS256", typ: "JWT" },
): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const head = encode(header);
  const payload = encode(claims);
  return `${head}.${payload}.${createHmac("sha256", secret).update(`${head}.${payload}`).digest("base64url")}`;
}

const accessToken = (userId: string, now = Math.floor(Date.now() / 1000)) =>
  signAccess({ iss: "gp-auth", type: "access", sub: userId, iat: now, exp: now + 3600 });

async function startBridge(options: BridgeOptions = {}) {
  const httpServer = createServer();
  const bridge = new EventBridge(httpServer, {
    jwtSecret: JWT_SECRET,
    serviceToken: SERVICE_TOKEN,
    corsOrigin: "https://app.example",
    ...options,
  });
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  activeServer = httpServer;
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("bridge did not bind a port");
  return { bridge, url: `http://127.0.0.1:${address.port}` };
}

async function connectClient(url: string, options: ClientOptions = {}): Promise<ClientSocket> {
  const socket = connect(url, {
    path: "/bridge",
    transports: ["websocket"],
    reconnection: false,
    forceNew: true,
    ...options,
    // The bridge allowlists SPA origins; a Node client has no browser Origin.
    extraHeaders: { Origin: "https://app.example", ...(options.extraHeaders ?? {}) },
  });
  activeSockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
  return socket;
}

function collect<T = any>(socket: ClientSocket, event: string): T[] {
  const seen: T[] = [];
  socket.on(event, (data: T) => seen.push(data));
  return seen;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("EventBridge basic", () => {
  it("should import EventBridge successfully", () => {
    expect(EventBridge).toBeDefined();
  });

  it("should map aviator state", () => {
    const state = mapAviatorState({
      myBets: [{ id: 1, amount: 20 }],
      width: 1500,
      userInfo: {
        balance: 1000,
        userType: true,
        img: "avatar.png",
        userName: "testuser",
        f: { auto: true, betted: false, cashouted: false, betAmount: 20, target: 2 },
        s: { auto: false, betted: false, cashouted: false, betAmount: 20, target: 2 },
      },
      fautoCashoutState: false,
      finState: false,
      fdeState: false,
      fsingle: false,
      fincrease: 0,
      fdecrease: 0,
      fsingleAmount: 0,
      fdefaultBetAmount: 20,
      sautoCashoutState: false,
      sautoCound: 0,
      sincrease: 0,
      sdecrease: 0,
      ssingleAmount: 0,
      sinState: false,
      sdeState: false,
      ssingle: false,
      sdefaultBetAmount: 20,
      myUnityContext: {},
      currentProgress: 0.5,
      unityState: false,
      unityLoading: false,
      currentTarget: 0,
    });

    expect(state.myBets).toHaveLength(1);
    expect(state.userInfo.balance).toBe(1000);
    expect(state.currentProgress).toBe(0.5);
  });

  it("should map aviator bet format", () => {
    const betData = { betAmount: 20, target: 2, type: "f", auto: true };
    const result = mapBetToAviator(betData);

    expect(result).toEqual({
      betAmount: 20,
      target: 2,
      type: "f",
      auto: true,
    });
  });
});

describe("bridge credential verification", () => {
  it("accepts only a signed platform access token", () => {
    const now = Math.floor(Date.now() / 1000);
    const token = signAccess({ iss: "gp-auth", type: "access", sub: USER_A, exp: now + 60 }, JWT_SECRET, { alg: "HS256" });
    expect(verifyAviatorToken(token, JWT_SECRET, now)).toEqual({ userId: USER_A });
  });

  it("rejects forged cert-* tokens and arbitrary long tokens", () => {
    const now = Math.floor(Date.now() / 1000);
    expect(verifyAviatorToken(`cert-${USER_A}`, JWT_SECRET, now)).toBeNull();
    expect(verifyAviatorToken("a".repeat(96), JWT_SECRET, now)).toBeNull();
    expect(verifyAviatorToken("cert-" + "a".repeat(64), JWT_SECRET, now)).toBeNull();
  });

  it("rejects wrong issuer, token type, expiry, signature and algorithm", () => {
    const now = Math.floor(Date.now() / 1000);
    const token = (claims: Record<string, unknown>, header?: Record<string, unknown>, secret = JWT_SECRET) =>
      signAccess(claims, secret, header);
    expect(verifyAviatorToken(token({ iss: "other", type: "access", sub: USER_A, exp: now + 60 }), JWT_SECRET, now)).toBeNull();
    expect(verifyAviatorToken(token({ iss: "gp-auth", type: "refresh", sub: USER_A, exp: now + 60 }), JWT_SECRET, now)).toBeNull();
    expect(verifyAviatorToken(token({ iss: "gp-auth", type: "access", sub: USER_A, exp: now - 1 }), JWT_SECRET, now)).toBeNull();
    expect(verifyAviatorToken(token({ iss: "gp-auth", type: "access", sub: USER_A, exp: now + 60 }, { alg: "none" }), JWT_SECRET, now)).toBeNull();
    expect(verifyAviatorToken(token({ iss: "gp-auth", type: "access", sub: USER_A, exp: now + 60 }, undefined, "other-secret"), JWT_SECRET, now)).toBeNull();
  });

  it("parses the cert query without treating it as an identity", () => {
    const token = accessToken(USER_A);
    expect(parseAviatorCert({ cert: `cert=${token}` })).toBe(token);
    expect(parseAviatorCert({ token })).toBe(token);
    expect(parseAviatorCert({ cert: "cert-attacker" })).toBe("cert-attacker");
    expect(parseCorsOrigins("https://app.example, https://admin.example")).toEqual([
      "https://app.example",
      "https://admin.example",
    ]);
    expect(parseCorsOrigins("https://app.example")).not.toContain("*");
    expect(parseCorsOrigins("*")).not.toContain("*");
  });
});

describe("EventBridge socket isolation", () => {
  it("rejects private events from an unauthenticated or header-spoofing socket", async () => {
    const { bridge, url } = await startBridge();
    const spoofed = await connectClient(url, { extraHeaders: { "x-user-id": USER_A } });
    const player = await connectClient(url, { auth: { token: accessToken(USER_A) } });

    const calls: Array<{ data: any; userId: string | null }> = [];
    bridge.on("myInfo", (data, userId) => calls.push({ data, userId }));
    const echoes = collect(player, "bridge:myInfo");
    const rejections = collect<any>(spoofed, "bridge:error");
    // A socket connecting later must not be announced to an earlier one.
    const otherConnections = collect<any>(player, "bridge_connected");
    await connectClient(url, { auth: { token: accessToken(USER_B) } });

    spoofed.emit("myInfo", { userId: USER_A, balance: "999999" });
    await wait(150);

    expect(calls).toEqual([]);
    expect(echoes).toEqual([]);
    expect(otherConnections).toEqual([]);
    expect(rejections).toEqual([expect.objectContaining({ code: "UNAUTHORIZED" })]);
    expect(bridge.getClients().has(spoofed.id!)).toBe(false);
  });

  it("passes the verified userId to handlers and echoes private events only to that user's room", async () => {
    const { bridge, url } = await startBridge();
    const a1 = await connectClient(url, { auth: { token: accessToken(USER_A) } });
    const a2 = await connectClient(url, { auth: { token: accessToken(USER_A) } });
    const b = await connectClient(url, { auth: { token: accessToken(USER_B) } });

    const calls: Array<{ data: any; userId: string | null }> = [];
    bridge.on("myInfo", (data, userId) => calls.push({ data, userId }));
    const a1Echoes = collect(a1, "bridge:myInfo");
    const a2Echoes = collect(a2, "bridge:myInfo");
    const bEchoes = collect(b, "bridge:myInfo");

    a1.emit("myInfo", { balance: 42 });
    await wait(150);

    expect(calls).toEqual([{ data: { balance: 42 }, userId: USER_A }]);
    expect(a1Echoes).toHaveLength(1);
    expect(a2Echoes).toHaveLength(1);
    expect(bEchoes).toEqual([]);
    expect(bridge.getClients().get(a1.id!)).toMatchObject({ userId: USER_A });

    a1.disconnect();
    await wait(50);
    expect(bridge.getClients().has(a1.id!)).toBe(false);
  });

  it("never broadcasts private frames globally", async () => {
    const { bridge, url } = await startBridge();
    const a = await connectClient(url, { auth: { token: accessToken(USER_A) } });
    const b = await connectClient(url, { auth: { token: accessToken(USER_B) } });
    const aEchoes = collect(a, "bridge:myInfo");
    const bEchoes = collect(b, "bridge:myInfo");

    expect(() => bridge.broadcast("myInfo", { secret: true })).toThrow(/requires a userId/);
    bridge.broadcast("myInfo", { secret: true }, USER_A);
    await wait(150);

    expect(aEchoes).toEqual([{ secret: true }]);
    expect(bEchoes).toEqual([]);
  });

  it("accepts an authenticated service credential, not x-user-id headers", async () => {
    const { bridge, url } = await startBridge();
    const service = await connectClient(url, {
      auth: { serviceToken: SERVICE_TOKEN, userId: USER_A },
      extraHeaders: { "x-user-id": USER_B },
    });
    const calls: Array<{ data: any; userId: string | null }> = [];
    bridge.on("myInfo", (data, userId) => calls.push({ data, userId }));

    service.emit("myInfo", { source: "service" });
    await wait(150);

    expect(calls).toEqual([{ data: { source: "service" }, userId: USER_A }]);
    expect(bridge.getClients().get(service.id!)).toMatchObject({ userId: USER_A, service: true });
  });
});
