import { useCallback, useEffect, useState } from "react";
import { useSelector } from "react-redux";
import { Card, Money, Chip, EmptyState, SectionTitle, Badge, MovementAmount, ErrorState, TimeAgo, Skeleton } from "@gp/ui";
import { endpoints } from "../../api/client.js";
import type { RootState } from "../../app/store.js";
import type { WalletTransaction } from "../../api/client.js";

/**
 * Play-money wallet: the balance and its history only.
 *
 * There is deliberately no deposit or withdrawal surface. The product is a
 * free play-money game, so credits can only come from gameplay, bonuses and
 * tournaments, and nothing can be exchanged for money. The payment screens
 * still exist as code for deployments that enable real-money rails, but this
 * client never routes to them.
 */
const FILTERS = [
  { id: "all", label: "All", icon: "🧾" },
  { id: "bet", label: "Bets", icon: "🎲" },
  { id: "payout", label: "Payouts", icon: "💰" },
  { id: "bonus", label: "Bonuses", icon: "🎁" },
] as const;

export function WalletScreen() {
  const { balance, currency } = useSelector((s: RootState) => s.session);
  const [rows, setRows] = useState<WalletTransaction[] | null>(null);
  const [txError, setTxError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<string>("all");

  const loadTransactions = useCallback(() => {
    setTxError(null);
    setRows(null);
    setRefreshing(true);
    endpoints.transactions(undefined, 50)
      .then((r) => setRows(r.items))
      .catch((e) => setTxError(e instanceof Error ? e.message : "Could not load transactions"))
      .finally(() => setRefreshing(false));
  }, []);

  useEffect(() => {
    void loadTransactions();
  }, [loadTransactions]);

  const visibleRows = (rows ?? []).filter((r) =>
    filter === "all" ? true : r.type.toLowerCase().includes(filter),
  );

  return (
    <div className="motion-enter flex flex-col gap-4 p-3">
      <Card
        className="p-4"
        style={{ background: "linear-gradient(135deg, color-mix(in srgb, var(--success) 18%, var(--surface)), var(--surface))" }}
      >
        <p className="text-[var(--text-xs)] font-semibold uppercase tracking-widest text-[var(--text-muted)]">
          Available
        </p>
        <Money value={balance} currency={currency} size="xl" sign="none" />
        {/* The wallet balance is the spendable balance; the bonus/escrow split
         * is optional server-side and not held in client session state, so no
         * figure is fabricated here. */}
      </Card>

      <section>
        <SectionTitle>History</SectionTitle>
        <div className="no-scrollbar mb-3 flex gap-2 overflow-x-auto">
          {FILTERS.map((f) => (
            <Chip key={f.id} active={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.icon} {f.label}
            </Chip>
          ))}
        </div>
        <Card>
          {txError ? (
            <ErrorState message={txError} onRetry={() => { setTxError(null); void loadTransactions(); }} />
          ) : !rows ? (
            <div aria-busy={refreshing} className="flex flex-col gap-2 p-3">
              {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14" />)}
            </div>
          ) : visibleRows.length === 0 ? (
            <EmptyState icon="🧾" title="No transactions yet" message="Your bets, payouts and bonuses will appear here." />
          ) : (
            visibleRows.map((r) => (
              <div key={r.id} className="flex items-center gap-3 border-b border-[var(--border)] p-3 last:border-0">
                <span aria-hidden className="text-xl">
                  {r.type.includes("bet") ? "🎲" : r.type.includes("payout") ? "💰" : "🎁"}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[var(--text-sm)] font-semibold capitalize">{r.type.replace(/_/g, " ")}</p>
                  <p className="text-[var(--text-xs)] text-[var(--text-muted)]"><TimeAgo at={r.createdAt} /></p>
                </div>
                <div className="text-right">
                  <MovementAmount type={r.type} amount={r.amount} size="sm" />
                  <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
                    bal <Money value={r.balanceAfter} size="sm" sign="none" />
                  </p>
                </div>
              </div>
            ))
          )}
        </Card>
      </section>

      <p className="flex flex-wrap items-center justify-center gap-2 pb-2 text-center text-[var(--text-xs)] text-[var(--text-muted)]">
        Play credits only. Nothing here can be withdrawn or exchanged for money.
        <Badge tone="info">provably fair</Badge>
      </p>
    </div>
  );
}
