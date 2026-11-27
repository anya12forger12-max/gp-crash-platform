import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { Button, Card, Money, Chip, EmptyState, SectionTitle, Badge, MovementAmount, AsyncState, TimeAgo, InlineMessage } from "@gp/ui";
import { Bitcoin, Banknote, ArrowDownToLine, ArrowUpFromLine } from "lucide-react";
import { endpoints } from "../../api/client.js";
import { balanceUpdated, type AppDispatch, type RootState } from "../../app/store.js";
import type { WalletTransaction } from "../../api/client.js";

type Tab = "deposit" | "withdraw" | "transactions";

const FILTERS = [
  { id: "all", label: "All", icon: "🧾" },
  { id: "deposit", label: "Deposits", icon: "⬇️" },
  { id: "withdraw", label: "Withdrawals", icon: "⬆️" },
  { id: "bet", label: "Bets", icon: "🎲" },
  { id: "payout", label: "Payouts", icon: "💰" },
] as const;

export function WalletScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const { balance, currency } = useSelector((s: RootState) => s.session);
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>("deposit");
  const [method, setMethod] = useState<"crypto" | "fiat">("crypto");
  const [rows, setRows] = useState<WalletTransaction[] | null>(null);
  const [txError, setTxError] = useState<string | null>(null);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>("all");

  const loadBalance = useCallback(() => {
    setBalanceError(null);
    endpoints.balance()
      .then((r) => dispatch(balanceUpdated(r.balance)))
      .catch((e) => setBalanceError(e instanceof Error ? e.message : "Could not refresh balance"));
  }, [dispatch]);

  // A deep link or refresh can open the wallet before any game/VIP screen has
  // refreshed the store balance, so load it directly on mount.
  useEffect(() => {
    void loadBalance();
  }, [loadBalance]);

  const loadTransactions = useCallback(() => {
    setTxError(null);
    // Show the skeleton again while retrying, and never leave `rows` null after
    // a failure: AsyncState checks loading before error, so a null list would
    // hide the retry button behind a permanent spinner.
    setRows(null);
    endpoints.transactions(undefined, 50)
      .then((r) => setRows(r.items))
      .catch((e) => {
        setRows([]);
        setTxError(e instanceof Error ? e.message : "Could not load transactions");
      });
  }, []);

  useEffect(() => {
    if (tab !== "transactions") return;
    void loadTransactions();
  }, [tab, loadTransactions]);

  const visibleRows = (rows ?? []).filter((r) =>
    filter === "all" ? true : r.type.toLowerCase().includes(filter),
  );

  return (
    <div className="flex flex-col gap-4 p-3">
      <Card
        className="cp-card p-4"
        style={{ background: "linear-gradient(135deg, color-mix(in srgb, var(--success) 18%, var(--surface)), var(--surface))" }}
      >
        <p className="text-[var(--text-xs)] font-semibold uppercase tracking-widest text-[var(--text-muted)]">
          Available
        </p>
        <Money value={balance} currency={currency} size="xl" sign="none" />
        {balanceError ? (
          <InlineMessage tone="error" className="mt-2 rounded-[var(--radius-input)] px-3 py-2">
            <span>{balanceError}</span>{" "}
            <Button variant="ghost" size="sm" onClick={() => void loadBalance()}>Retry balance</Button>
          </InlineMessage>
        ) : null}
        {/* The wallet balance is the spendable balance; the bonus/escrow split
         * is optional server-side and not held in client session state, so no
         * figure is fabricated here. */}
      </Card>

      <div className="flex gap-2">
        {(["deposit", "withdraw", "transactions"] as const).map((t) => (
          <Chip key={t} active={tab === t} onClick={() => setTab(t)} className="flex-1 capitalize">
            {t}
          </Chip>
        ))}
      </div>

      {tab === "deposit" ? (
        <Card className="flex flex-col gap-3 p-3">
          <div className="grid grid-cols-2 gap-2">
            <MethodTile
              active={method === "crypto"}
              onClick={() => setMethod("crypto")}
              icon={<Bitcoin size={20} />}
              title="Crypto"
              hint="USDT, BTC, SOL"
              gradient="linear-gradient(135deg, var(--warning), var(--primary))"
            />
            <MethodTile
              active={method === "fiat"}
              onClick={() => setMethod("fiat")}
              icon={<Banknote size={20} />}
              title="Fiat"
              hint="UPI, Bank"
              gradient="linear-gradient(135deg, var(--success), var(--info))"
            />
          </div>
          <Button fullWidth size="lg" onClick={() => navigate(method === "crypto" ? "/wallet/deposit/crypto" : "/wallet/deposit/fiat")}>
            Continue
          </Button>
        </Card>
      ) : null}

      {tab === "withdraw" ? (
        <Card className="flex flex-col gap-3 p-3">
          <EmptyState
            icon="🏦"
            title="Withdraw your winnings"
            message="Withdrawals are reviewed by our risk engine. Larger amounts may need a manual approval."
            action={
              <Button onClick={() => navigate("/wallet/withdraw")}>
                <ArrowUpFromLine size={16} /> Start a withdrawal
              </Button>
            }
          />
        </Card>
      ) : null}

      {tab === "transactions" ? (
        <section>
          <SectionTitle><span className="cp-glitch">History</span></SectionTitle>
          <div className="no-scrollbar mb-3 flex gap-2 overflow-x-auto">
            {FILTERS.map((f) => (
              <Chip key={f.id} active={filter === f.id} onClick={() => setFilter(f.id)}>
                {f.icon} {f.label}
              </Chip>
            ))}
          </div>
          <Card>
            <AsyncState
              loading={!rows}
              error={txError}
              onRetry={() => void loadTransactions()}
              empty={visibleRows.length === 0}
              emptyIcon="🧾"
              emptyTitle="No transactions yet"
              emptyMessage="Your deposits, bets and payouts will appear here."
              rows={4}
            >
              {visibleRows.map((r) => (
                <div key={r.id} className="flex items-center gap-3 border-b border-[var(--border)] p-3 last:border-0">
                  <span aria-hidden className="text-xl">
                    {r.type.includes("bet") ? "🎲" : r.type.includes("payout") ? "💰" : "⬇️"}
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
              ))}
            </AsyncState>
          </Card>
        </section>
      ) : null}

      <p className="flex items-center justify-center gap-2 pb-2 text-center text-[var(--text-xs)] text-[var(--text-muted)]">
        <ArrowDownToLine size={12} />
        Deposits are credited only after network confirmation.
        <Badge tone="info">provably fair</Badge>
      </p>
    </div>
  );
}

function MethodTile({
  active,
  onClick,
  icon,
  title,
  hint,
  gradient,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  title: string;
  hint: string;
  gradient: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="gp-pressable gp-focus-ring gp-selectable relative overflow-hidden rounded-[var(--radius-card)] border p-3 text-left"
      style={{
        borderColor: active ? "var(--primary)" : "var(--border)",
        background: active ? gradient : "var(--surface-2)",
        color: active ? "#fff" : "var(--text)",
      }}
    >
      <div className="flex items-center gap-2">
        {icon}
        <div>
          <p className="text-[var(--text-sm)] font-bold">{title}</p>
          <p className="text-[var(--text-xs)] opacity-80">{hint}</p>
        </div>
      </div>
    </button>
  );
}
