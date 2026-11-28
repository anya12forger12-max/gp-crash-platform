import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Badge, Button, Card, EmptyState, Skeleton } from "@gp/ui";
import { endpoints } from "../../api/client.js";
import { hapticNotification } from "../../lib/native-bridge.js";

type Reward = { code: string; name: string; description: string; kind: string; metric: string; target: string; repeatable: boolean; active: boolean; amount?: string };
type ProgressItem = { reward: Reward; reached: boolean; status: string; reason: string | null };
type Claim = { id: string; rewardCode: string; kind: string; amount: string; createdAt: string };

const MISSIONS = [
  { id: "explore-crash", title: "Ride the curve", description: "Open Aviator Crash and place a demo stake.", route: "/crash" },
  { id: "explore-roulette", title: "Spin the wheel", description: "Visit Roulette and place a demo bet.", route: "/roulette" },
  { id: "explore-blackjack", title: "Beat the dealer", description: "Open Blackjack and start a hand.", route: "/blackjack" },
  { id: "profile-customize", title: "Shape your identity", description: "Open your profile settings.", route: "/profile" },
  { id: "leaderboard", title: "Check the ranks", description: "View the live leaderboard.", route: "/leaderboard" },
];

export function ProgressionScreen() {
  const navigate = useNavigate();
  const [catalogue, setCatalogue] = useState<Reward[] | null>(null);
  const [progress, setProgress] = useState<ProgressItem[] | null>(null);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState<string | null>(null);

  const load = async () => {
    try {
      const [cat, prog, claimRes] = await Promise.all([
        endpoints.rewardsCatalogue(),
        endpoints.rewardsProgress(),
        endpoints.rewardsClaims(),
      ]);
      setCatalogue(cat.items);
      setProgress(prog.items);
      setClaims(claimRes.items);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load progression");
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const completedAchievements = (progress ?? []).filter((item) => item.reached).length;
  const totalAchievements = progress?.length ?? 0;
  const completionWidth = totalAchievements > 0
    ? `${(completedAchievements / totalAchievements) * 100}%`
    : "0%";

  const claim = async (code: string) => {
    setClaiming(code);
    try {
      await endpoints.claimReward(code);
      await hapticNotification("success");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Claim failed");
    } finally {
      setClaiming(null);
    }
  };

  if (error) {
    return <div className="p-4"><EmptyState title="Progression unavailable" message={error} action={<Button onClick={() => void load()}>Retry</Button>} /></div>;
  }
  if (!catalogue || !progress) {
    return <div className="flex flex-col gap-3 p-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div>;
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      <Card className="p-5">
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--accent)]">Player progression</p>
              <h1 className="font-display text-[var(--text-2xl)] font-extrabold">Rewards</h1>
            </div>
            <Badge tone={completedAchievements > 0 ? "success" : "neutral"}>
              {completedAchievements}/{totalAchievements} unlocked
            </Badge>
          </div>
          <div
            className="h-3 overflow-hidden rounded-full bg-[var(--surface-2)]"
            role="progressbar"
            aria-label="Achievements unlocked"
            aria-valuemin={0}
            aria-valuemax={Math.max(1, totalAchievements)}
            aria-valuenow={completedAchievements}
          >
            <div className="h-full rounded-full bg-brand transition-all duration-slow" style={{ width: completionWidth }} />
          </div>
          <p className="text-[var(--text-sm)] text-[var(--text-muted)]">
            Rewards below come from the server. Unlock achievements to claim them.
          </p>
        </div>
      </Card>

      <section>
        <h2 className="mb-2 font-display text-[var(--text-lg)] font-bold">Daily missions</h2>
        <div className="flex flex-col gap-3">
          {MISSIONS.map((mission) => (
            <Card key={mission.id} className="p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-display font-bold">{mission.title}</p>
                  <p className="text-[var(--text-sm)] text-[var(--text-muted)]">{mission.description}</p>
                </div>
                <Button size="sm" onClick={() => navigate(mission.route)}>Start</Button>
              </div>
            </Card>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-2 font-display text-[var(--text-lg)] font-bold">Achievement collection</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {progress.map((item) => (
            <Card key={item.reward.code} className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-display font-bold">{item.reward.name}</p>
                  <p className="text-[var(--text-sm)] text-[var(--text-muted)]">{item.reward.description}</p>
                  <p className="mt-1 text-[var(--text-xs)] text-[var(--text-muted)]">
                    {item.reward.metric.replace(/_/g, " ")} · target {item.reward.target}
                  </p>
                </div>
                <Badge tone={item.reached ? "success" : "neutral"}>{item.reached ? "Unlocked" : "Locked"}</Badge>
              </div>
              {item.reached && item.reward.kind !== "monetary" ? (
                <Button
                  size="sm"
                  className="mt-3"
                  loading={claiming === item.reward.code}
                  onClick={() => void claim(item.reward.code)}
                >
                  Claim reward
                </Button>
              ) : null}
            </Card>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-2 font-display text-[var(--text-lg)] font-bold">Reward inventory</h2>
        {claims.length === 0 ? (
          <EmptyState title="No rewards claimed yet" message="Complete achievements to unlock rewards." />
        ) : (
          <div className="flex flex-col gap-2">
            {claims.map((claim) => (
              <Card key={claim.id} className="p-3">
                <div className="flex items-center justify-between">
                  <span className="font-display font-bold">{claim.rewardCode}</span>
                  <span className="text-[var(--text-xs)] text-[var(--text-muted)]">{new Date(claim.createdAt).toLocaleString()}</span>
                </div>
              </Card>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
