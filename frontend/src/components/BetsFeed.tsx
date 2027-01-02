import { useEffect, useState } from "react";
import { useGameStore } from "../lib/store";
import { useT } from "../lib/use-t";
import { formatMoney } from "../lib/multiplier";
import { apiUrl } from "../lib/api";

type TopWin = { betId: string; username: string; multiplier: string; amount: string; payout: string; createdAt: string };

/* BetsFeed (Frontend Design Specification §9): All bets / My bets / Top. */
export function BetsFeed() {
  const [tab, setTab] = useState<"all" | "mine" | "top">("all");
  const feed = useGameStore((s) => s.feed);
  const myBets = useGameStore((s) => s.myBets);
  const betCount = useGameStore((s) => s.betCount);
  const totalStaked = useGameStore((s) => s.totalStaked);
  const { t, locale } = useT();
  const currency = useGameStore((s) => s.currency);
  const [top, setTop] = useState<TopWin[]>([]);

  useEffect(() => {
    if (tab !== "top") return;
    let cancelled = false;
    fetch(apiUrl("/v1/stats/top?limit=20&period=day"))
      .then((r) => r.json())
      .then((body) => { if (!cancelled && body?.success) setTop(body.data.items ?? []); })
      .catch(() => { /* keep last known top list */ });
    return () => { cancelled = true; };
  }, [tab]);

  return (
    <div className="panel" style={{ flex: 1 }}>
      <div className="panel-tabs">
        <button className={`panel-tab ${tab === "all" ? "active" : ""}`} onClick={() => setTab("all")}>{t("feed.all")}</button>
        <button className={`panel-tab ${tab === "mine" ? "active" : ""}`} onClick={() => setTab("mine")}>{t("feed.mine")}</button>
        <button className={`panel-tab ${tab === "top" ? "active" : ""}`} onClick={() => setTab("top")}>{t("feed.top")}</button>
      </div>

      <div className="feed-head">
        <span>{t("feed.bets", { count: betCount })}</span>
        <span>{t("feed.staked", { amount: formatMoney(totalStaked, currency, locale) })}</span>
      </div>

      <div className="panel-body">
        {tab === "all" &&
          (feed.length === 0 ? (
            <Empty text={t("feed.emptyAll")} />
          ) : (
            feed.map((f, i) => (
              <div className="feed-row" key={i}>
                <span className="feed-user">{mask(f.username)}</span>
                <span className="feed-amount">{formatMoney(f.amount, currency, locale)}</span>
                {f.type === "cashout" ? (
                  <span className="feed-mult win">{Number(f.multiplier).toFixed(2)}x</span>
                ) : (
                  <span className="feed-mult lose">{t("feed.bet")}</span>
                )}
              </div>
            ))
          ))}

        {tab === "mine" &&
          (myBets.length === 0 ? (
            <Empty text={t("feed.emptyMine")} />
          ) : (
            myBets.map((b) => (
              <div className="feed-row" key={b.betId}>
                <span className="feed-user">{t("feed.panel", { panel: b.panel })}</span>
                <span className="feed-amount">{formatMoney(b.amount, currency, locale)}</span>
                <span className={`feed-mult ${b.status === "won" ? "win" : "lose"}`}>
                  {b.status === "won" ? `${Number(b.cashedMult).toFixed(2)}x` : b.status}
                </span>
              </div>
            ))
          ))}

        {tab === "top" &&
          (top.length === 0 ? (
            <Empty text={t("feed.emptyTop")} />
          ) : (
            top.map((f) => (
              <div className="feed-row" key={f.betId}>
                <span className="feed-user">{mask(f.username)}</span>
                <span className="feed-amount">{formatMoney(f.payout ?? "0", currency, locale)}</span>
                <span className="feed-mult win">{Number(f.multiplier).toFixed(2)}x</span>
              </div>
            ))
          ))}
      </div>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div style={{ color: "var(--text-muted)", fontSize: 13, padding: 12, textAlign: "center" }}>{text}</div>;
}

function mask(name: string): string {
  if (name.length <= 3) return "***";
  return `${name[0]}***${name[name.length - 1]}`;
}
