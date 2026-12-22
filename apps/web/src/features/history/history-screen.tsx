import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Button, Card, Chip, EmptyState, ErrorState, Money, Multiplier, SectionTitle, Skeleton, Badge, TimeAgo } from "@gp/ui";
import { endpoints } from "../../api/client.js";
import { ART, PageFrame, PageIntro } from "../../components/visual-system.js";
import { ReceiptText } from "lucide-react";

type Bet = {
  betId: string; roundId: string; game: string; amount: string;
  multiplier?: string | null; payout: string; status: string;
  placedAt: string; settledAt?: string | null;
};

const STATUS_FILTERS = [
  { id: "", label: "All" },
  { id: "cashed_out", label: "Won" },
  { id: "lost", label: "Lost" },
  { id: "cancelled", label: "Cancelled" },
] as const;

export function HistoryScreen() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<string>("");
  const [bets, setBets] = useState<Bet[] | null>(null);
  // the history service names this figure `totalPayout`; the client asked for
  // `totalWon`, so the "Won" row on this screen was always undefined
  const [summary, setSummary] = useState<{ totalWagered: string; totalPayout: string; net: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  // One loader for both the initial fetch and pagination. Two competing
  // loaders previously kept rows from the old filter alive and hid refresh
  // failures behind stale results.
  const load = useCallback(async (nextOffset: number, replace: boolean) => {
    setError(null);
    if (replace) {
      setBets(null);
      setSummary(null);
      setTotal(null);
    } else {
      setLoadingMore(true);
    }
    try {
      const r = await endpoints.historyBets({ status: status || undefined, limit: 20, offset: nextOffset });
      setBets((prev) => (replace || !prev ? r.items : [...prev, ...r.items]));
      setSummary(r.summary);
      setTotal(r.total);
      setOffset(nextOffset + r.items.length);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load history");
    } finally {
      setLoadingMore(false);
    }
  }, [status]);

  useEffect(() => {
    void load(0, true);
  }, [load]);

  const hasMore = total !== null && offset < total;
  if (error && !bets) return <ErrorState message={error} onRetry={() => void load(0, true)} />;

  return (
    <PageFrame>
      <PageIntro
        eyebrow="Your record"
        title="Bet history"
        artwork={ART.casino}
        description="Every bet shown here comes from the history service. Nothing is reconstructed or estimated."
      />
      <div className="no-scrollbar flex gap-2 overflow-x-auto">
        {STATUS_FILTERS.map((f) => (
          <Chip key={f.id} active={status === f.id} onClick={() => setStatus(f.id)}>
            {f.label}
          </Chip>
        ))}
      </div>

      {error && bets ? (
        <p role="alert" className="animate-pop-in rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] p-3 text-[var(--text-sm)] font-semibold text-[var(--danger)]">
          {error}
        </p>
      ) : null}

      {summary ? (
        <Card className="grid grid-cols-3 gap-2 p-3 text-center">
          <div>
            <p className="text-[var(--text-xs)] text-[var(--text-muted)]">Wagered</p>
            <Money value={summary.totalWagered} size="sm" sign="none" />
          </div>
          <div>
            <p className="text-[var(--text-xs)] text-[var(--text-muted)]">Won</p>
            <Money value={summary.totalPayout} size="sm" sign="none" />
          </div>
          <div>
            <p className="text-[var(--text-xs)] text-[var(--text-muted)]">Net</p>
            <Money value={summary.net} size="sm" />
          </div>
        </Card>
      ) : null}

      {!bets ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}
        </div>
      ) : bets.length === 0 ? (
        <EmptyState
          icon={<ReceiptText size={28} aria-hidden />}
          title="No bets yet"
          message="Your placed bets will appear here with multiplier and payout."
          action={<Button onClick={() => navigate("/crash")}>Play Crash</Button>}
        />
      ) : (
        <Card>
          {bets.map((b) => (
            <button
              key={b.betId}
              type="button"
              onClick={() => navigate(`/history/${b.betId}`)}
              className="flex w-full items-center gap-3 border-b border-[var(--border)] p-3 text-left last:border-0"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-[var(--text-sm)] font-semibold capitalize">{b.game}</p>
                <p className="text-[var(--text-xs)] text-[var(--text-muted)]"><TimeAgo at={b.placedAt} /></p>
              </div>
              {b.multiplier ? <Multiplier value={Number(b.multiplier)} size="sm" /> : null}
              <div className="text-right">
                <Money value={b.amount} size="sm" sign="none" />
                <p className="text-[var(--text-xs)]"><Money value={b.payout} size="sm" /></p>
              </div>
              <Badge tone={b.status === "cashed_out" ? "success" : b.status === "lost" ? "danger" : "neutral"}>
                {b.status.replace("_", " ")}
              </Badge>
            </button>
          ))}
        </Card>
      )}

      {bets && bets.length > 0 && hasMore ? (
        <Button variant="ghost" fullWidth loading={loadingMore} disabled={loadingMore} onClick={() => void load(offset, false)}>
          {loadingMore ? "Loading…" : "Load more"}
        </Button>
      ) : null}
      {bets && bets.length > 0 && total !== null && !hasMore ? (
        <p className="py-2 text-center text-[var(--text-xs)] text-[var(--text-muted)]">
          You’re all caught up · {bets.length} of {total} bets
        </p>
      ) : null}
    </PageFrame>
  );
}

export function HistoryDetailScreen() {
  const { betId } = useParams<{ betId: string }>();
  const navigate = useNavigate();
  const [bet, setBet] = useState<null | (Bet & { serverSeedHash?: string; clientSeed?: string; nonce?: number; verifyPath?: string })>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!betId) return;
    setError(null);
    try {
      setBet(await endpoints.historyBet(betId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load bet");
    }
  }, [betId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return (
    <PageFrame>
      <PageIntro
        eyebrow="Round detail"
        title="Round unavailable"
        artwork={ART.casino}
        description="This round could not be loaded from the history service. No figures have been guessed."
        actions={<Button variant="ghost" size="sm" onClick={() => navigate(-1)}>Back to history</Button>}
      />
      <ErrorState message={error} onRetry={() => void load()} />
    </PageFrame>
  );
  if (!bet) return <div className="p-3"><Skeleton className="h-40" /></div>;

  return (
    <div className="flex flex-col gap-4 p-3">
      <SectionTitle>Bet detail</SectionTitle>
      <Card className="flex flex-col gap-2 p-4">
        <Row label="Game" value={bet.game} />
        <Row label="Amount" value={<Money value={bet.amount} size="sm" sign="none" />} />
        <Row label="Multiplier" value={bet.multiplier ? <Multiplier value={Number(bet.multiplier)} size="sm" /> : "—"} />
        <Row label="Payout" value={<Money value={bet.payout} size="sm" />} />
        <Row label="Status" value={bet.status} />
        <Row label="Round" value={<code className="truncate text-[var(--text-xs)]">{bet.roundId}</code>} />
        {bet.serverSeedHash ? <Row label="Seed hash" value={<code className="truncate text-[var(--text-xs)]">{bet.serverSeedHash}</code>} /> : null}
        {bet.clientSeed ? <Row label="Client seed" value={<code className="truncate text-[var(--text-xs)]">{bet.clientSeed}</code>} /> : null}
        {bet.nonce != null ? <Row label="Nonce" value={String(bet.nonce)} /> : null}
        <Row label="Placed" value={<TimeAgo at={bet.placedAt} />} />
      </Card>
      {bet.roundId ? (
        <Button fullWidth onClick={() => navigate(`/fairness/verify/${bet.roundId}`)}>
          Verify this round
        </Button>
      ) : null}
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[var(--text-sm)] text-[var(--text-muted)]">{label}</span>
      <span className="text-[var(--text-sm)] font-semibold">{value}</span>
    </div>
  );
}
