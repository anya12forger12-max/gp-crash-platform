import type { AuthUserRow } from "./repo.js";

/**
 * Canonical identifier rules shared by the Postgres repository and the in-memory
 * test repository. The SQL equivalent lives in migrations/004 and must stay in
 * lockstep with `canonicalPhone`: an index built with a different expression
 * would enforce uniqueness on a different value than the one we store.
 */

export function canonicalEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function canonicalPhone(value: string): string {
  // Digits only: "+1 (415) 555-0100" and "14155550100" must be the same
  // identifier for login, collision checks and the unique index alike.
  return value.replace(/[^0-9]/g, "");
}

export function canonicalUsername(value: string): string {
  // Usernames are case-sensitive by contract; only surrounding whitespace is
  // insignificant (and the request schema already rejects it).
  return value.trim();
}

/** SQL expression for a canonical phone number. `column` is always an internal identifier/parameter. */
export function normalizedPhoneSql(column: string): string {
  return `regexp_replace(${column}, '[^0-9]', '', 'g')`;
}

/** True when `identifier` is already used as ANY identifier of `user`. */
export function userHasIdentifier(user: AuthUserRow, identifier: string): boolean {
  if (user.username !== null && canonicalUsername(user.username) === identifier) return true;
  if (user.email !== null && canonicalEmail(user.email) === identifier) return true;
  if (user.phone !== null && canonicalPhone(user.phone) === identifier) return true;
  return false;
}

/**
 * Login lookup priority: username, then email, then phone. Callers pass three
 * independently canonicalised values to the query, so a login that looks like
 * a formatted phone and one that looks like an email cannot both win by
 * accident of row order.
 */
export function loginCandidates(login: string): { username: string; email: string; phone: string } {
  return {
    username: canonicalUsername(login),
    email: canonicalEmail(login),
    phone: canonicalPhone(login),
  };
}

export function loginPriority(user: AuthUserRow, candidates: ReturnType<typeof loginCandidates>): number {
  if (user.username !== null && user.username === candidates.username) return 0;
  if (user.email !== null && canonicalEmail(user.email) === candidates.email) return 1;
  return 2;
}
