import { checkMoney, toDecimal } from "@gp/shared-types";
import type { AdminRole } from "./tokens.js";

/**
 * Withdrawal approval ceiling from OPENCODE_ADMIN_FINANCIAL_SECURITY_PROMPT.md §1A.
 *
 * The platform has a single denomination (docs/DECISIONS.md: "Single-currency
 * wallet"), so the numeric amount is the unit of account; no FX conversion is
 * invented here. Inclusive at the limit: finance may approve *up to* 5,000,
 * a superadmin is required above it.
 */
export const FINANCE_WITHDRAWAL_LIMIT = "5000.00000000";

export type AuthorityResult = { allowed: true } | { allowed: false; reason: string };

export function withdrawalApprovalAuthority(role: AdminRole, amount: unknown): AuthorityResult {
  const checked = checkMoney(amount);
  if (!checked.ok) {
    return { allowed: false, reason: "withdrawal amount is unavailable for authority checks" };
  }
  if (role === "superadmin") return { allowed: true };
  if (role !== "finance") {
    return { allowed: false, reason: "insufficient role for withdrawal approval" };
  }
  if (checked.value!.gt(toDecimal(FINANCE_WITHDRAWAL_LIMIT))) {
    return { allowed: false, reason: "withdrawals above 5,000 require superadmin approval" };
  }
  return { allowed: true };
}
