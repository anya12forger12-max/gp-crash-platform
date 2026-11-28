import type { ReactNode } from "react";
import { Badge, Card, Chip, EmptyState, Multiplier } from "@gp/ui";
import { formatCurrency, t } from "../../../i18n/index.js";
import { TopWins, type TopWinRow } from "./top-wins.js";

export type FeedTab = "all" | "wins" | "mine" | "top" | "chat";

/** One rendered feed row; names and amounts are already server-owned strings. */
export interface FeedRow {
  key: string;
  username: string;
  amount: string;
  multiplier?: string;
  payout?: string;
}

/**
 * Prompt 4 §9 — one left-hand panel for the live feed, the player's own bets,
 * top wins and chat.
 *
 * The store already caps the feed at 200 rows; this component renders that
 * bounded set in a fixed-height scroller. A virtualizer can be added if the
 * upstream cap is raised, but adding one here would not make an uncapped feed
 * safe.
 */
export function BetsFeed({
  tab,
  onTab,
  rows,
  wins,
  chat,
  disconnected,
  mine,
}: {
  tab: FeedTab;
  onTab: (next: FeedTab) => void;
  rows: FeedRow[];
  wins: TopWinRow[];
  chat: ReactNode;
  disconnected: boolean;
  mine: boolean;
}) {
  const tabs: Array<[FeedTab, string]> = [
    ["all", `🎰 ${t("prompt4.tabAll")}`],
    ["wins", `✨ ${t("prompt4.tabWins")}`],
    ["mine", `🎯 ${t("prompt4.tabMine")}`],
    ["top", `🏆 ${t("prompt4.tabTop")}`],
    ["chat", `💬 ${t("prompt4.tabChat")}`],
  ];
  const totalStake = rows.reduce((sum, row) => {
    // Only for the informational header. No payout is ever computed here.
    const value = Number(row.amount);
    return Number.isFinite(value) ? sum + value : sum;
  }, 0);

  return (
    <Card className="flex min-h-0 flex-col shadow-md" data-testid="bets-feed">
      <div className="no-scrollbar flex gap-2 overflow-x-auto border-b border-[var(--hairline)] p-2">
        {tabs.map(([key, label]) => (
          <Chip key={key} active={tab === key} onClick={() => onTab(key)} className="flex-1 whitespace-nowrap">
            {label}
          </Chip>
        ))}
      </div>

      {tab !== "chat" && tab !== "top" ? (
        <div className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] px-3 py-2 text-[var(--text-xs)] text-[var(--text-muted)]">
          <span className="tabular-nums">
            {rows.length} {t("prompt4.players")} · {formatCurrency(totalStake)} {t("prompt4.staked")}
          </span>
          <Badge tone={disconnected ? "warning" : "success"}>
            {disconnected ? t("prompt4.reconnecting") : t("prompt4.live")}
          </Badge>
        </div>
      ) : null}

      {tab === "chat" ? (
        chat
      ) : tab === "top" ? (
        <TopWins wins={wins} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={mine ? "🎯" : tab === "wins" ? "✨" : "🎰"}
          title={mine ? t("prompt4.noRoundBets") : tab === "wins" ? t("prompt4.noWins") : t("prompt4.waitingBets")}
          message={
            mine
              ? t("prompt4.noRoundBetsHint")
              : tab === "wins"
                ? t("prompt4.noWinsHint")
                : t("prompt4.waitingBetsHint")
          }
        />
      ) : (
        <ul className="flex max-h-[46vh] flex-col divide-y divide-[var(--border)] overflow-y-auto lg:max-h-[calc(100vh-14rem)]">
          {rows.map((row) => (
            <li key={row.key} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="truncate text-[var(--text-muted)]">
                {mine ? t("prompt4.yourBet") : row.username}
              </span>
              <span className="tabular-nums font-display font-bold">{row.amount}</span>
              {row.multiplier ? <Multiplier value={Number(row.multiplier)} size="sm" /> : null}
              {row.payout && Number(row.payout) > 0 ? (
                <Badge tone="success">{row.payout}</Badge>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {disconnected ? (
        <p className="px-3 py-2 text-xs text-[var(--text-muted)]" data-testid="feed-offline">
          {t("prompt4.reconnectFeed")}
        </p>
      ) : null}
    </Card>
  );
}
