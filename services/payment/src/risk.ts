import { toDecimal } from "@gp/shared-types";

/**
 * Withdrawal risk scoring (OPENCODE_FINANCIAL_INFRASTRUCTURE_PROMPT.md §D).
 *
 * Produces a 0-100 score and a band that decides the withdrawal's fate:
 *   < 30  auto-approve (charged immediately)
 *   30-70 hold (awaiting_approval, admin review)
 *   > 70  freeze (rejected outright, account flagged)
 *
 * The score is a sum of weighted signals. Each signal is independent and
 * clamped, so a single bad signal cannot dominate the whole score.
 */

export type RiskBand = "auto" | "hold" | "freeze";

export interface RiskContext {
  /** amount being withdrawn */
  amount: string;
  /** player's current withdrawable balance */
  balance: string;
  /** number of withdrawals in the last 24h */
  withdrawalsLast24h: number;
  /** total withdrawn in the last 24h */
  withdrawnLast24h: string;
  /** total deposited in the last 30 days */
  depositedLast30d: string;
  /** number of distinct accounts seen on this device */
  deviceAccountCount: number;
  /** number of distinct devices for this account */
  accountDeviceCount: number;
  /** recent win streak length (consecutive wins) */
  winStreak: number;
  /** whether the account is newly created (< 7 days) */
  isNewAccount: boolean;
}

export interface RiskResult {
  score: number;
  band: RiskBand;
  signals: Record<string, number>;
}

/**
 * Signals an external client must supply. Velocity/turnover are derived from
 * this service's own payment history and the amount from the request, so the
 * caller cannot fake a benign score by hardcoding them.
 */
export type ExternalRiskSignals = Omit<RiskContext, "amount" | "withdrawalsLast24h" | "withdrawnLast24h">;

export function scoreWithdrawal(ctx: RiskContext): RiskResult {
  const signals: Record<string, number> = {};
  let score = 0;

  const amount = toDecimal(ctx.amount);
  const balance = toDecimal(ctx.balance);

  // 1. Velocity: many withdrawals in 24h
  const velocityScore = Math.min(ctx.withdrawalsLast24h * 10, 30);
  signals.velocity = velocityScore;
  score += velocityScore;

  // 2. Turnover ratio: withdrawn vs deposited (high ratio = risk)
  const deposited = toDecimal(ctx.depositedLast30d);
  if (deposited.gt(0)) {
    const ratio = toDecimal(ctx.withdrawnLast24h).div(deposited);
    const turnoverScore = ratio.gt(0.5) ? Math.min(Math.round(ratio.toNumber() * 20), 25) : 0;
    signals.turnover = turnoverScore;
    score += turnoverScore;
  }

  // 3. Amount relative to balance (>80% = risk)
  if (balance.gt(0)) {
    const pct = amount.div(balance).toNumber();
    if (pct > 0.8) {
      const amtScore = Math.min(Math.round((pct - 0.8) * 100), 20);
      signals.amount_ratio = amtScore;
      score += amtScore;
    }
  }

  // 4. Device cluster: multiple accounts on same device
  if (ctx.deviceAccountCount > 2) {
    const deviceScore = Math.min((ctx.deviceAccountCount - 2) * 15, 25);
    signals.device_cluster = deviceScore;
    score += deviceScore;
  }

  // 5. Multi-device account
  if (ctx.accountDeviceCount > 3) {
    const multiDeviceScore = Math.min((ctx.accountDeviceCount - 3) * 10, 15);
    signals.multi_device = multiDeviceScore;
    score += multiDeviceScore;
  }

  // 6. New account high withdrawal
  if (ctx.isNewAccount && amount.gt(100)) {
    signals.new_account = 15;
    score += 15;
  }

  // 7. Win streak (recent big wins followed by withdrawal = potential fraud)
  if (ctx.winStreak > 5) {
    const streakScore = Math.min((ctx.winStreak - 5) * 5, 15);
    signals.win_streak = streakScore;
    score += streakScore;
  }

  score = Math.min(score, 100);

  let band: RiskBand;
  if (score < 30) band = "auto";
  else if (score <= 70) band = "hold";
  else band = "freeze";

  return { score, band, signals };
}
