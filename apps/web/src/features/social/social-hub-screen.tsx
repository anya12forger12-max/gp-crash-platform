import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Badge, Button, Card, EmptyState, SectionTitle, Skeleton } from "@gp/ui";
import { endpoints } from "../../api/client.js";

type Tournament = Awaited<ReturnType<typeof endpoints.tournaments>>["items"][number];
type ChatRoom = Awaited<ReturnType<typeof endpoints.chatRooms>>["rooms"][number];
type LeaderEntry = Awaited<ReturnType<typeof endpoints.leaderboard>>["entries"][number];
type PokerTable = Awaited<ReturnType<typeof endpoints.pokerTable>>;

/**
 * Social hub — the "living casino" front door for Phase 25.
 *
 * Everything shown here is either real backend data or is labelled as a demo.
 * There is no friends service in this deployment, so player discovery is built
 * from real public surfaces (leaderboard, chat, tournaments, poker table)
 * rather than from a fabricated friend graph.
 */
export function SocialHubScreen() {
  const navigate = useNavigate();
  const [tournaments, setTournaments] = useState<Tournament[] | null>(null);
  const [rooms, setRooms] = useState<ChatRoom[] | null>(null);
  const [leaders, setLeaders] = useState<LeaderEntry[] | null>(null);
  const [poker, setPoker] = useState<PokerTable | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.allSettled([
      endpoints.tournaments(undefined, 6).then((r) => live && setTournaments(r.items)),
      endpoints.chatRooms().then((r) => live && setRooms(r.rooms)),
      endpoints.leaderboard("weekly").then((r) => live && setLeaders(r.entries.slice(0, 5))),
      endpoints.pokerTable().then((r) => live && setPoker(r)),
    ]).then((results) => {
      if (!live) return;
      const failed = results.find((r) => r.status === "rejected");
      if (failed && failed.status === "rejected") {
        setError(failed.reason instanceof Error ? failed.reason.message : "Could not load the social hub");
      }
    });
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className="neo2077 min-h-full bg-[#07090D] text-[#F3F6FC]">
      <div className="relative overflow-hidden border-b border-[#00E5FF]/20 bg-gradient-to-br from-[#07090D] via-[#10141C] to-[#07090D] px-4 py-8">
        <div className="pointer-events-none absolute inset-0 opacity-40" style={{ background: "radial-gradient(circle at 20% 20%, #00E5FF22 0%, transparent 45%), radial-gradient(circle at 80% 70%, #9B5CFF22 0%, transparent 45%)" }} />
        <div className="relative mx-auto max-w-5xl">
          <p className="text-xs font-bold uppercase tracking-[0.3em] text-[#00E5FF]">Neo-2077 Social Casino</p>
          <h1 className="mt-2 text-3xl font-black tracking-tight">Living casino universe</h1>
          <p className="mt-2 max-w-2xl text-sm text-[#9AA8C7]">
            Discover players, join shared tables, enter tournaments, and track your identity across the platform.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button onClick={() => navigate("/rooms")}>Browse rooms</Button>
            <Button variant="ghost" onClick={() => navigate("/tournaments")}>Tournaments</Button>
            <Button variant="ghost" onClick={() => navigate("/profile")}>My identity</Button>
          </div>
        </div>
      </div>

      <div className="mx-auto grid max-w-5xl gap-4 p-4 lg:grid-cols-2">
        <Card className="border border-[#00E5FF]/20 bg-[#10141C] p-4">
          <SectionTitle action={<Link to="/tournaments" className="text-xs text-[#00E5FF]">View all</Link>}>Featured tournaments</SectionTitle>
          {tournaments === null ? (
            <div className="flex flex-col gap-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14" />)}</div>
          ) : tournaments.length === 0 ? (
            <EmptyState icon="🏆" title="No tournaments" message="Operators have not published any yet." />
          ) : (
            <ul className="flex flex-col gap-2">
              {tournaments.map((t) => (
                <li key={t.code} className="rounded-xl border border-[#00E5FF]/15 bg-[#07090D]/60 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{t.name}</p>
                      <p className="text-xs text-[#9AA8C7]">
                        {t.status} · entry {t.entryFee} · pool {t.prizePool} · {t.maxEntries} seats
                      </p>
                    </div>
                    <Badge tone={t.status === "open" ? "success" : "neutral"}>{t.status}</Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="border border-[#9B5CFF]/20 bg-[#10141C] p-4">
          <SectionTitle action={<Link to="/leaderboard" className="text-xs text-[#9B5CFF]">Full board</Link>}>Weekly leaders</SectionTitle>
          {leaders === null ? (
            <div className="flex flex-col gap-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10" />)}</div>
          ) : leaders.length === 0 ? (
            <EmptyState icon="📊" title="No winners yet" message="Settled wins will appear here." />
          ) : (
            <ul className="flex flex-col gap-1">
              {leaders.map((e) => (
                <li key={e.rank} className="flex items-center gap-2 rounded-lg px-2 py-1.5">
                  <span className="w-6 text-center font-bold text-[#D8B56A]">{e.rank}</span>
                  <span className="min-w-0 flex-1 truncate text-sm">{e.username}{e.isSelf ? " (you)" : ""}</span>
                  <span className="text-xs text-[#9AA8C7]">{e.bestMultiplier}×</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="border border-[#FF2DAA]/20 bg-[#10141C] p-4">
          <SectionTitle action={<Link to="/rooms" className="text-xs text-[#FF2DAA]">Open rooms</Link>}>Active rooms</SectionTitle>
          <ul className="flex flex-col gap-2">
            <li className="rounded-xl border border-[#FF2DAA]/15 bg-[#07090D]/60 p-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-semibold">Poker table</p>
                  <p className="text-xs text-[#9AA8C7]">
                    {poker ? `${poker.view?.seats.length ?? 0}/${6} seated · ${poker.view?.status ?? "loading"}` : "Loading…"}
                  </p>
                </div>
                <Button size="sm" onClick={() => navigate("/poker")}>Join</Button>
              </div>
            </li>
            <li className="rounded-xl border border-[#FF2DAA]/15 bg-[#07090D]/60 p-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-semibold">Crash round</p>
                  <p className="text-xs text-[#9AA8C7]">Live multiplier room · server-authoritative</p>
                </div>
                <Button size="sm" onClick={() => navigate("/crash")}>Join</Button>
              </div>
            </li>
            <li className="rounded-xl border border-[#FF2DAA]/15 bg-[#07090D]/60 p-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-semibold">Lobby chat rooms</p>
                  <p className="text-xs text-[#9AA8C7]">{rooms ? `${rooms.length} room(s)` : "Loading…"}</p>
                </div>
                <Button size="sm" onClick={() => navigate("/rooms")}>Browse</Button>
              </div>
            </li>
          </ul>
        </Card>

        <Card className="border border-[#D8B56A]/20 bg-[#10141C] p-4">
          <SectionTitle>Community activity</SectionTitle>
          {error ? <p role="alert" className="text-sm text-[#FF2DAA]">{error}</p> : null}
          <p className="text-sm text-[#9AA8C7]">
            Real chat, tournament and game events flow through the realtime gateway. Open a room to see live messages.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="ghost" size="sm" onClick={() => navigate("/notifications")}>Notifications</Button>
            <Button variant="ghost" size="sm" onClick={() => navigate("/chat")}>Lobby chat</Button>
            <Button variant="ghost" size="sm" onClick={() => navigate("/history")}>My activity</Button>
          </div>
        </Card>
      </div>
    </div>
  );
}
