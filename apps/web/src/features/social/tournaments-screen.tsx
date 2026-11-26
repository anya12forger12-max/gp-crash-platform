import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useSelector } from "react-redux";
import { AsyncState, Badge, Button, Card, InlineMessage, LoadingState, Money, SectionTitle } from "@gp/ui";
import type { RootState } from "../../app/store.js";
import { endpoints } from "../../api/client.js";

type Tournament = Awaited<ReturnType<typeof endpoints.tournaments>>["items"][number];

export function TournamentsScreen() {
  const user = useSelector((s: RootState) => s.session.user);
  const balance = useSelector((s: RootState) => s.session.balance);
  const currency = useSelector((s: RootState) => s.session.currency);
  const [status, setStatus] = useState<string | undefined>(undefined);
  const [items, setItems] = useState<Tournament[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof endpoints.tournament>>["tournament"] | null>(null);
  const [standings, setStandings] = useState<Awaited<ReturnType<typeof endpoints.tournamentStandings>>["standings"] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function loadList() {
    setItems(null);
    try {
      const r = await endpoints.tournaments(status, 50);
      setItems(r.items);
      if (!selected && r.items.length > 0) setSelected(r.items[0]!.code);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load tournaments");
    }
  }

  useEffect(() => {
    void loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  useEffect(() => {
    if (!selected) return;
    setDetail(null);
    setStandings(null);
    setNotice(null);
    Promise.all([endpoints.tournament(selected), endpoints.tournamentStandings(selected, 50)])
      .then(([d, s]) => {
        setDetail(d.tournament);
        setStandings(s.standings);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load tournament"));
  }, [selected]);

  async function enter() {
    if (!selected || !detail) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await endpoints.enterTournament(selected, detail.entryFee);
      setNotice(`Entered ${r.tournament}. Prize pool now ${r.prizePool}.`);
      const [d, s] = await Promise.all([endpoints.tournament(selected), endpoints.tournamentStandings(selected, 50)]);
      setDetail(d.tournament);
      setStandings(s.standings);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not enter tournament");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="neo2077 min-h-full bg-[#07090D] text-[#F3F6FC] p-4">
      <div className="mx-auto max-w-5xl">
        <div className="mb-4 flex items-center justify-between">
          <h1 className="text-2xl font-black">Tournaments</h1>
          <Link to="/social" className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-sm text-[#00E5FF]">Back to hub</Link>
        </div>

        <InlineMessage tone="warning" className="mb-4">
          Entry fees are charged to your wallet balance and prizes are credited to your
          withdrawable balance. This is real-money tournament play, not demo credit.
        </InlineMessage>

        <div className="mb-4 flex gap-2">
          {[
            { label: "All", value: undefined },
            { label: "Open", value: "open" },
            { label: "Running", value: "running" },
            { label: "Finished", value: "finished" },
            { label: "Settled", value: "settled" },
          ].map((f) => (
            <button
              key={f.label}
              type="button"
              onClick={() => setStatus(f.value)}
              aria-pressed={status === f.value}
              className={`gp-pressable gp-focus-ring gp-selectable min-h-11 min-w-11 rounded-full px-3 py-1 text-xs font-semibold ${status === f.value ? "bg-[#00E5FF] text-[#07090D]" : "border border-[#00E5FF]/30 text-[#9AA8C7]"}`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {error ? <InlineMessage tone="error" className="mb-3">{error}</InlineMessage> : null}
        {notice ? <InlineMessage tone="success" className="mb-3">{notice}</InlineMessage> : null}

        <div className="grid gap-4 lg:grid-cols-[1fr_1.2fr]">
          <Card className="border border-[#00E5FF]/20 bg-[#10141C] p-3">
            <SectionTitle>Tournament list</SectionTitle>
            <AsyncState
              loading={items === null}
              empty={(items?.length ?? 0) === 0}
              emptyIcon="🏆"
              emptyTitle="No tournaments"
              emptyMessage="No tournaments match this filter."
              rows={4}
            >
              <ul className="flex flex-col gap-2">
                {(items ?? []).map((t) => (
                  <li key={t.code}>
                    <button
                      type="button"
                      onClick={() => setSelected(t.code)}
                      aria-pressed={selected === t.code}
                      className={`gp-pressable gp-focus-ring gp-selectable w-full rounded-xl border p-3 text-left ${selected === t.code ? "border-[#00E5FF] bg-[#00E5FF]/10" : "border-[#00E5FF]/15 bg-[#07090D]/60"}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-semibold">{t.name}</p>
                        <Badge tone={t.status === "open" ? "success" : "neutral"}>{t.status}</Badge>
                      </div>
                      <p className="mt-1 text-xs text-[#9AA8C7]">
                        {t.code} · entry {t.entryFee} · pool {t.prizePool}
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
            </AsyncState>
          </Card>

          <Card className="border border-[#9B5CFF]/20 bg-[#10141C] p-4">
            <SectionTitle>Details</SectionTitle>
            {!detail ? (
              <LoadingState label="Loading tournament details…" rows={3} />
            ) : (
              <>
                <h2 className="text-xl font-bold">{detail.name}</h2>
                <p className="mt-1 text-xs text-[#9AA8C7]">{detail.code}</p>
                <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
                  <div><span className="text-[#9AA8C7]">Status</span><p className="font-semibold">{detail.status}</p></div>
                  <div><span className="text-[#9AA8C7]">Entry fee</span><p className="font-semibold">{detail.entryFee}</p></div>
                  <div><span className="text-[#9AA8C7]">Prize pool</span><p className="font-semibold">{detail.prizePool}</p></div>
                  <div><span className="text-[#9AA8C7]">Max entries</span><p className="font-semibold">{detail.maxEntries}</p></div>
                  <div><span className="text-[#9AA8C7]">Starts</span><p className="font-semibold">{new Date(detail.startsAt).toLocaleString()}</p></div>
                  <div><span className="text-[#9AA8C7]">Ends</span><p className="font-semibold">{new Date(detail.endsAt).toLocaleString()}</p></div>
                </div>
                {detail.status === "open" && user ? (
                  <div className="mt-4">
                    <p className="mb-2 text-xs text-[#9AA8C7]">Balance: <Money value={balance} currency={currency} /></p>
                    <Button fullWidth onClick={() => void enter()} loading={busy} disabled={busy}>
                      Enter tournament
                    </Button>
                  </div>
                ) : null}
                {detail.status === "open" && !user ? (
                  <p className="mt-4 text-sm text-[#9AA8C7]">Sign in to enter.</p>
                ) : null}

                <div className="mt-5">
                  <SectionTitle>Standings</SectionTitle>
                  <AsyncState
                    loading={standings === null}
                    empty={(standings?.length ?? 0) === 0}
                    emptyIcon="📋"
                    emptyTitle="No standings"
                    emptyMessage="No entries yet."
                    rows={2}
                  >
                    <ul className="flex flex-col gap-1">
                      {(standings ?? []).map((s, i) => (
                        <li key={s.userId} className="flex items-center gap-2 rounded-lg px-2 py-1.5">
                          <span className="w-6 text-center font-bold text-[#D8B56A]">{i + 1}</span>
                          <span className="min-w-0 flex-1 truncate text-sm">{s.username ?? s.userId.slice(0, 8)}</span>
                          <span className="text-xs text-[#9AA8C7]">{s.bestMultiplier}×</span>
                          <Money value={s.winnings} size="sm" />
                        </li>
                      ))}
                    </ul>
                  </AsyncState>
                </div>
              </>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
