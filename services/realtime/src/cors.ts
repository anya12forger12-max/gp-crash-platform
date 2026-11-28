/**
 * CORS helpers, matching services/api-gateway/src/cors.ts.
 *
 * The socket service could not import the gateway package (no workspace
 * dependency exists, and the Docker build copies one service at a time), so
 * the allowlist logic is deliberately kept identical here: `CORS_ORIGIN` is a
 * comma-separated SPA origin list, a wildcard is rejected in production, and
 * only exact allowlisted Origins are echoed. `credentials: true` with `*` is
 * not a valid browser configuration, so it must never be emitted.
 */
export interface CorsConfig {
  origins: string[];
}

export function parseOrigins(value: string, isProduction: boolean): CorsConfig {
  const origins = value.split(",").map((o) => o.trim()).filter(Boolean);
  if (isProduction && origins.includes("*")) {
    throw new Error("CORS_ORIGIN must not contain * in production");
  }
  return { origins };
}

/** @returns the origin to echo when allowlisted, else null (no ACAO header). */
export function allowedOrigin(origin: string | undefined, cfg: CorsConfig): string | null {
  if (!origin) return null;
  return cfg.origins.includes(origin) ? origin : null;
}
