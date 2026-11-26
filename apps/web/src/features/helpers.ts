// thin re-export so feature screens do not each reach into app internals
import { ApiError } from "../api/client.js";

export { api, ApiError, endpoints } from "../api/client.js";
export type { RootState, AppDispatch } from "../app/store.js";

/** Shared error-text fallback. Server messages are already human-readable. */
export const errorMessage = (e: unknown, fallback: string): string =>
  e instanceof Error ? e.message : fallback;

/** Keeps a server refusal verbatim; unexpected errors use the screen's copy. */
export const refusalMessage = (e: unknown, fallback: string): string =>
  e instanceof ApiError ? e.message : errorMessage(e, fallback);
