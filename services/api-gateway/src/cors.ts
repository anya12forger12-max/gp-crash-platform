/**
 * CORS helpers. Per 02_API.md §Gateway: the SPA origin list is `CORS_ORIGIN`
 * (comma-separated) — gateway must NOT echo arbitrary origins. In production
 * wildcards are forbidden; allowedOrigin() returns null when the request
 * Origin is not allowlisted (no Access-Control-Allow-Origin header emitted).
 */
export interface CorsConfig {
  origins: string[];
}

/** CORS_ORIGIN value in dev allows localhost SPA ports; prod must allowlist. */
export function parseOrigins(value: string, isProduction: boolean): CorsConfig {
  const origins = value.split(",").map((o) => o.trim()).filter(Boolean);
  if (isProduction && origins.includes("*")) {
    throw new Error("CORS_ORIGIN must not contain * in production");
  }
  return { origins };
}

/**
 * @returns the {origin} to echo back when allowlisted, else null. When we
 * return null the reply has no ACAO header → browser blocks the request.
 */
export function allowedOrigin(origin: string | undefined, cfg: CorsConfig): string | null {
  if (!origin) return null;
  return cfg.origins.includes(origin) ? origin : null;
}
