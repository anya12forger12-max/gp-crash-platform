/**
 * JWT identity constants shared by the auth service, the API gateway and the
 * realtime socket handshake (Aviator prompt 1 §10: "JWT sessions with short
 * lifetimes and audience checks").
 *
 * One source of truth for issuer + audience so a token minted in auth and
 * verified in gateway/realtime cannot drift apart. The audience is what keeps a
 * player token minted for one logical identity from being replayed as another
 * credential type or service hop without re-minting.
 */
export const JWT_ISSUER = "gp-auth";
export const JWT_AUDIENCE = "gp-platform";
