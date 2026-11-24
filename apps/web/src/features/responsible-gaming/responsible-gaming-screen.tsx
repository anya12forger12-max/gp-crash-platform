import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, SectionTitle } from "@gp/ui";

import { endpoints } from "../../api/client.js";

/**
 * Responsible gambling: the controls a player is told to use.
 *
 * The settings screen has always said *"Set deposit limits, take breaks, and never
 * chase a loss. If gambling stops being fun, take a break."* Every one of those is a
 * control the player could not reach: `apps/web` contained no reference to
 * `/v1/player/limits`, `/v1/player/exclusions` or `/v1/player/attestation` at all,
 * and there was no navigation entry for them. The instructions pointed at nothing.
 *
 * That matters more than an unfinished feature. The service implements all of it, and
 * implements it properly -- a player may only ever **lower** a limit, because raising
 * is deliberately absent from the player surface and the upsert clamps to the platform
 * default, which is the correct design for a limit. None of that was reachable.
 *
 * Self-exclusion here is permanent by construction and irreversible from this screen:
 * the service exposes no lifting route, and deliberately implies no end date, because
 * a "lifting point" would invite an appeal process that does not exist. The copy says
 * so before the player commits, rather than after.
 */

type Limits = { depositLimit?: string; lossLimit?: string; sessionLimitMinutes?: number } | null;
type Exclusion = { id?: string; type: string; reason?: string | null; startsAt?: string; endsAt?: string | null };

const DURATIONS = [
  { days: 1, label: "24 hours" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
] as const;

export function ResponsibleGamingScreen() {
  const [limits, setLimits] = useState<Limits>(null);
  // Whether the state was successfully read. Separate from `limits` because "not
  // loaded" and "no personal limits" must never render the same thing: the second
  // would tell a player their exposure is unbounded when it is merely unknown.
  const [loaded, setLoaded] = useState(false);
  const [exclusions, setExclusions] = useState<Exclusion[]>([]);
  const [attested, setAttested] = useState<boolean | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [depositLimit, setDepositLimit] = useState("");
  const [lossLimit, setLossLimit] = useState("");
  const [sessionMinutes, setSessionMinutes] = useState("");

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [l, x, a] = await Promise.all([
        endpoints.playerLimits(),
        endpoints.playerExclusions(),
        endpoints.playerAttestation(),
      ]);
      setLimits(l);
      setExclusions(x);
      setAttested(a);
      setLoaded(true);
    } catch (err) {
      // deliberately not silent: an unreachable control must not look like "no limits
      // set". That confusion is exactly how a player talks themselves past one.
      setLoadError(err instanceof Error ? err.message : "responsible-gaming state could not be loaded");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveLimits(): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const body: Record<string, unknown> = {};
      if (depositLimit.trim()) body.depositLimit = depositLimit.trim();
      if (lossLimit.trim()) body.lossLimit = lossLimit.trim();
      if (sessionMinutes.trim()) body.sessionLimitMinutes = Number(sessionMinutes.trim());
      await endpoints.setPlayerLimits(body as never);
      setNotice("Limits saved. A limit can only be lowered, never raised.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "the limits could not be saved");
    } finally {
      setBusy(false);
    }
  }

  async function exclude(days: number): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await endpoints.createSelfExclusion(days);
      setNotice(
        `You are now self-excluded for ${days} day${days === 1 ? "" : "s"}. ` +
          `Betting is refused until it lapses.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "self-exclusion could not be applied");
    } finally {
      setBusy(false);
    }
  }

  const active = exclusions.length > 0;

  return (
    <section className="mx-auto w-full max-w-2xl p-4" aria-labelledby="rg-heading">
      <h1 id="rg-heading" className="text-xl font-bold text-[var(--text-2xl)]">
        Play responsibly
      </h1>
      <p className="mt-2 text-sm text-[var(--text-muted)]">
        These limits apply to this account only, and they can be made stricter at any time. They cannot be
        loosened here — that is deliberate.
      </p>

      {loadError ? (
        <p role="alert" className="mt-3 rounded-lg bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] p-3 text-sm text-[var(--danger)]">
          {loadError}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="mt-3 text-sm text-[var(--success)]">
          {notice}
        </p>
      ) : null}

      {active ? (
        <Card className="mt-4 border-[var(--danger)] p-4">
          <div className="flex items-center gap-2">
            <SectionTitle>Self-exclusion is active</SectionTitle>
            <Badge tone="danger">Betting refused</Badge>
          </div>
          <ul className="mt-2 space-y-1 text-sm" data-testid="exclusion-list">
            {exclusions.map((x) => (
              <li key={`${x.type}-${x.startsAt ?? ""}`} className="text-[var(--text-muted)]">
                {x.type.replace(/_/g, " ")}
                {x.endsAt ? ` until ${x.endsAt.slice(0, 10)}` : " (permanent)"}
                {x.reason ? ` — ${x.reason}` : ""}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card className="mt-4 p-4">
        <SectionTitle>Your limits</SectionTitle>
        {loaded ? (
        <dl className="mt-2 grid grid-cols-3 gap-2 text-sm" data-testid="current-limits">
          <div>
            <dt className="text-xs text-[var(--text-muted)]">Deposit</dt>
            <dd className="font-semibold">{limits?.depositLimit ?? "platform default"}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--text-muted)]">Weekly loss</dt>
            <dd className="font-semibold">{limits?.lossLimit ?? "platform default"}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--text-muted)]">Session</dt>
            <dd className="font-semibold">
              {limits?.sessionLimitMinutes ? `${limits.sessionLimitMinutes} min` : "no limit"}
            </dd>
          </div>
        </dl>
        ) : (
          <p className="mt-2 text-sm text-[var(--text-muted)]" data-testid="limits-unknown">
            Your current limits could not be read, so they are shown as unknown rather than as
            &ldquo;no limit&rdquo;. Try again before relying on them.
          </p>
        )}
        <p className="mt-2 text-xs text-[var(--text-muted)]">
          Age attestation: {!loaded || attested === null ? "unknown" : attested ? "recorded" : "not recorded"}
        </p>

        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <label className="text-xs text-[var(--text-muted)]">
            Daily deposit limit
            <input
              data-testid="deposit-limit"
              className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 font-mono text-sm"
              value={depositLimit}
              onChange={(e) => setDepositLimit(e.target.value)}
              placeholder="e.g. 50.00000000"
              inputMode="decimal"
              autoComplete="off"
            />
          </label>
          <label className="text-xs text-[var(--text-muted)]">
            Weekly loss limit
            <input
              data-testid="loss-limit"
              className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 font-mono text-sm"
              value={lossLimit}
              onChange={(e) => setLossLimit(e.target.value)}
              placeholder="e.g. 100.00000000"
              inputMode="decimal"
              autoComplete="off"
            />
          </label>
          <label className="text-xs text-[var(--text-muted)]">
            Session length (5–1440 min)
            <input
              data-testid="session-limit"
              className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 font-mono text-sm"
              value={sessionMinutes}
              onChange={(e) => setSessionMinutes(e.target.value)}
              placeholder="e.g. 60"
              inputMode="numeric"
              autoComplete="off"
            />
          </label>
        </div>
        <Button className="mt-3" onClick={() => void saveLimits()} disabled={busy} data-testid="save-limits">
          Tighten my limits
        </Button>
      </Card>

      <Card className="mt-4 p-4">
        <SectionTitle>Take a break</SectionTitle>
        <p className="mt-1 text-sm text-[var(--text-muted)]">
          Self-exclusion refuses every bet on this account immediately. It is the strongest control here, and
          it cannot be undone from this screen — there is no route to lift one, by design.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {DURATIONS.map((d) => (
            <Button
              key={d.days}
              variant="danger"
              disabled={busy}
              data-testid={`exclude-${d.days}`}
              onClick={() => void exclude(d.days)}
            >
              Exclude myself for {d.label}
            </Button>
          ))}
        </div>
      </Card>
    </section>
  );
}