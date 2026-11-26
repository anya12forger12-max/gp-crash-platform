import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSelector } from "react-redux";
import { Button, Card, Money, Chip, EmptyState, SectionTitle, Badge, MovementAmount, ErrorState, TimeAgo, Skeleton } from "@gp/ui";
import { Bitcoin, Banknote, ArrowDownToLine, ArrowUpFromLine, Coins, ReceiptText, Dice5 } from "lucide-react";
import { ART, DemoCreditNote, PageFrame, PageIntro, StatTile } from "../../components/visual-system.js";
import { endpoints } from "../../api/client.js";
import type { RootState } from "../../app/store.js";
import type { WalletTransaction } from "../../api/client.js";

type Tab = "deposit" | "withdraw" | "transactions";

const FILTERS = [
  { id: "all", label: "All", icon: ReceiptText },
  { id: "deposit", label: "Deposits", icon: ArrowDownToLine },
  { id: "withdraw", label: "Withdrawals", icon: ArrowUpFromLine },
  { id: "bet", label: "Bets", icon: Dice5 },
  { id: "payout", label: "Payouts", icon: Coins },
] as const;

export function WalletScreen() {
  const { balance, currency } = useSelector((s: RootState) => s.session);
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>("deposit");
  const [method, setMethod] = useState<"crypto" | "fiat">("crypto");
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
    if (tab !== "transactions") return;
    void loadTransactions();
  }, [tab, loadTransactions]);

  const visibleRows = (rows ?? []).filter((r) =>
    filter === "all" ? true : r.type.toLowerCase().includes(filter),
  );

  return (
    <PageFrame>
      <PageIntro
        eyebrow="Credits & movements"
        title="Wallet"
        artwork={ART.casino}
        icon={<Coins size={22} aria-hidden />}
        description="Move demo credits and review the transactions the wallet service actually recorded."
        actions={<DemoCreditNote />}
      />
      <StatTile
        label="Available"
        value={<Money value={balance} currency={currency} size="xl" sign="none" />}
        hint="The spendable demo-credit balance reported by the wallet service."
        icon={<Coins size={18} aria-hidden />}
        tone="gold"
      />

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
            icon={<ArrowUpFromLine size={28} aria-hidden />}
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
          <SectionTitle>History</SectionTitle>
          <div className="no-scrollbar mb-3 flex gap-2 overflow-x-auto">
            {FILTERS.map((f) => (
              <Chip key={f.id} active={filter === f.id} onClick={() => setFilter(f.id)}>
                <f.icon size={13} aria-hidden /> {f.label}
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
              <EmptyState icon={<ReceiptText size={28} aria-hidden />} title="No transactions yet" message="Your deposits, bets and payouts will appear here." />
            ) : (
              visibleRows.map((r) => (
                <div key={r.id} className="flex items-center gap-3 border-b border-[var(--border)] p-3 last:border-0">
                  <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[color-mix(in_srgb,var(--cyan)_10%,transparent)] text-[var(--cyan)]">
                    {r.type.includes("bet") ? <Dice5 size={18} /> : r.type.includes("payout") ? <Coins size={18} /> : <ArrowDownToLine size={18} />}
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
      ) : null}

      <p className="flex items-center justify-center gap-2 pb-2 text-center text-[var(--text-xs)] text-[var(--text-muted)]">
        <ArrowDownToLine size={12} />
        Deposits are credited only after network confirmation.
        <Badge tone="info">provably fair</Badge>
      </p>
    </PageFrame>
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
      className="relative overflow-hidden rounded-[var(--radius-card)] border p-3 text-left transition-transform active:scale-[0.98]"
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
