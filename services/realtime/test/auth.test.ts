import { describe, it, expect } from "vitest";
import jwt from "jsonwebtoken";
import { JWT_AUDIENCE } from "@gp/shared-types";
import { tokenFromGatewayHeader, tokenFromSubprotocol, verifyHandshakeToken } from "../src/auth.js";

const SECRET = "realtime-access-secret-0123456789";

const mint = (claims: Record<string, unknown>) => jwt.sign(claims, SECRET, {
  algorithm: "HS256",
  issuer: "gp-auth",
  audience: JWT_AUDIENCE,
  subject: "player-1",
  expiresIn: "5m",
});

describe("socket handshake authentication", () => {
  it("reads a JWT from the gateway's internal header, not the URL", () => {
    const t = mint({ type: "access", role: "player" });
    expect(tokenFromGatewayHeader({ "x-gateway-token": t })).toBe(t);
    expect(tokenFromGatewayHeader({})).toBeNull();
    // kept for compatibility with deployments already using a subprotocol
    expect(tokenFromSubprotocol(`bearer.${t}`)).toBe(t);
  });

  it("accepts a real access token", () => {
    const result = verifyHandshakeToken(mint({ type: "access", role: "player", sid: "sid-1" }), SECRET);
    expect(result).toMatchObject({ ok: true, identity: { userId: "player-1", sessionId: "sid-1" } });
  });

  it("rejects a token minted for another issuer or token type", () => {
    const wrongIssuer = jwt.sign({ type: "access", role: "player" }, SECRET, {
      algorithm: "HS256", subject: "player-1", issuer: "someone-else", audience: JWT_AUDIENCE, expiresIn: "5m",
    });
    const wrongType = mint({ type: "refresh", role: "player" });
    expect(verifyHandshakeToken(wrongIssuer, SECRET)).toMatchObject({ ok: false, reason: "invalid" });
    expect(verifyHandshakeToken(wrongType, SECRET)).toMatchObject({ ok: false, reason: "invalid" });
  });
});
