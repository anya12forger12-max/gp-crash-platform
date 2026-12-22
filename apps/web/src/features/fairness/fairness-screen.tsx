import { useEffect, useState } from "react";
import { Card, Input } from "@gp/ui";
import { useLocation } from "react-router-dom";

import { endpoints } from "../../api/client.js";
import { computeCrashPointBrowser, verifyServerSeed } from "./verify.js";
import type { HistoryRound } from "../crash/components/history-strip.js";
import { ART, PageFrame, PageIntro } from "../../components/visual-system.js";

/**
 * The fairness page, so "Provably fair" is a claim a player can check.
 *
 * This route rendered a spinner placeholder while the app shell advertised a
 * "Provably Fair" destination, the splash screen announced "Provably fair · instant
 * payouts", and the crash screen showed a truncated server-seed hash next to chips
 * linking to `/fairness/verify`. Nothing verified anything: `apps/web/src` had no
 * hashing at all. The commitment was displayed and never checked, which is the
 * worst version of a fairness claim -- it looks like an assurance while offering no
 * way to test it.
 *
 * The flow is the standard commit-then-reveal: the server publishes
 * `SHA256(serverSeed)` before a round and reveals `serverSeed` after, and the player
 * recomputes the digest here in their own browser. The computation happens entirely
 * client-side -- there is no "verify" endpoint to ask, because asking the operator
 * whether the operator is honest proves nothing.
 */
export function FairnessScreen() {
  const location = useLocation();
  const historyRound = (location.state as { historyRound?: HistoryRound } | null)?.historyRound ?? null;
  const [seed, setSeed] = useState("");
  const [commitment, setCommitment] = useState("");
  const [clientSeed, setClientSeed] = useState("");
  const [nonce, setNonce] = useState("1");
  const [publishedCrashPoint, setPublishedCrashPoint] = useState("");
  const [result, setResult] = useState<{
    ok: boolean;
    computed?: string;
    problem?: string;
    crashPointComputed?: string;
    crashPointPublished?: string;
    crashPointOk?: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  /** History-chip deep links prefill every field the server revealed. */
  useEffect(() => {
    if (!historyRound) return;
    setSeed(historyRound.revealedSeed ?? "");
    setCommitment(historyRound.seedHash ?? "");
    setClientSeed(historyRound.clientSeed ?? "");
    setNonce(historyRound.nonce?.toString() ?? "1");
    setPublishedCrashPoint(Number.isFinite(historyRound.value) ? historyRound.value.toFixed(2) : "");
    setResult(null);
  }, [historyRound]);

  /** Record the server-published commitment for a round before reveal. */
  async function loadCommitment(): Promise<void> {
    setBusy(true);
    setResult(null);
    try {
      const version = await endpoints.fairnessSeeds();
      setCommitment(version.serverSeedHash);
    } catch {
      setResult({ ok: false, problem: "the published commitment could not be loaded" });
    } finally {
      setBusy(false);
    }
  }

  async function check(): Promise<void> {
    setBusy(true);
    setResult(null);
    try {
      const verdict = await verifyServerSeed(seed, commitment);
      let crashPointComputed: string | undefined;
      let crashPointOk: boolean | undefined;
      let problem = verdict.problem;
      const crashPointPublished = publishedCrashPoint.trim();

      // Commitment matching alone is not outcome verification. Recompute the
      // server-authoritative crash formula in this browser from revealed seed,
      // client seed, nonce and house edge; no server answer is trusted.
      if (verdict.ok && crashPointPublished) {
        if (!/^\d+$/.test(nonce.trim())) {
          problem = "nonce must be a non-negative integer";
          crashPointOk = false;
        } else if (!Number.isFinite(Number(crashPointPublished))) {
          problem = "published crash point must be a number";
          crashPointOk = false;
        } else {
          try {
            crashPointComputed = await computeCrashPointBrowser(seed, clientSeed, nonce.trim(), 0.01);
            const expected = Number(crashPointPublished).toFixed(2);
            crashPointOk = crashPointComputed === expected;
          } catch (err) {
            problem = err instanceof Error ? err.message : "the crash point could not be computed";
            crashPointOk = false;
          }
        }
      }

      setResult({
        ok: verdict.ok,
        computed: verdict.computed || undefined,
        problem,
        ...(crashPointComputed ? { crashPointComputed } : {}),
        ...(crashPointPublished ? { crashPointPublished } : {}),
        ...(crashPointOk !== undefined ? { crashPointOk } : {}),
      });
    } catch (err) {
      setResult({ ok: false, problem: err instanceof Error ? err.message : "the check could not run" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <PageFrame aria-label="Provably fair">
      <PageIntro
        eyebrow="Verify, don’t trust"
        title="Provably fair"
        artwork={ART.crash}
        description="Before each round the server commits to a seed by publishing its SHA-256 digest. When the round ends the seed is revealed, and your browser checks that the two agree and recomputes the crash point."
      />

      <Card className="mt-4 p-4">
        <h2 className="text-sm font-semibold text-[var(--text-2xl)]">1. Record the published commitment</h2>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          Do this before the round settles. A commitment copied afterwards is not evidence of anything.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            className="rounded-lg bg-[var(--primary)] px-3 py-1.5 text-sm font-semibold text-[var(--on-primary)] disabled:opacity-60"
            onClick={() => void loadCommitment()}
            disabled={busy}
          >
            Fetch the current round&rsquo;s commitment
          </button>
          <button
            type="button"
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm disabled:opacity-60"
            onClick={() => {
              const pasted = prompt("Paste the commitment") ?? "";
              if (pasted.trim()) setCommitment(pasted.trim());
            }}
            disabled={busy}
          >
            Paste it manually
          </button>
        </div>
        {commitment ? (
          <p className="mt-2 break-all font-mono text-xs text-[var(--text-2xl)]" data-testid="commitment">
            {commitment}
          </p>
        ) : null}
      </Card>

      <Card className="mt-4 p-4">
        <h2 className="text-sm font-semibold text-[var(--text-2xl)]">2. Verify the revealed round</h2>
        <Input
          label="Revealed server seed"
          id="revealed-seed"
          data-testid="revealed-seed"
          value={seed}
          onChange={(e) => setSeed(e.target.value)}
          placeholder="the seed revealed for that round"
          autoComplete="off"
          spellCheck={false}
          className="mt-2"
        />
        <Input
          label="Commitment recorded above"
          id="expected-commitment"
          data-testid="expected-commitment"
          value={commitment}
          onChange={(e) => setCommitment(e.target.value)}
          placeholder="64-character SHA-256 hex"
          autoComplete="off"
          spellCheck={false}
          className="mt-3"
        />
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-[1fr_1fr_8rem]">
          <Input
            label="Client seed"
            id="client-seed"
            data-testid="client-seed"
            value={clientSeed}
            onChange={(e) => setClientSeed(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <Input
            label="Round ID (optional)"
            id="round-id"
            value={historyRound?.roundId ?? ""}
            onChange={() => undefined}
            disabled
            placeholder="selected from history"
          />
          <Input
            label="Nonce"
            id="nonce"
            data-testid="nonce"
            value={nonce}
            onChange={(e) => setNonce(e.target.value.replace(/[^\d]/g, ""))}
            inputMode="numeric"
          />
        </div>
        <Input
          label="Published crash point (optional)"
          id="published-crash-point"
          data-testid="published-crash-point"
          value={publishedCrashPoint}
          onChange={(e) => setPublishedCrashPoint(e.target.value)}
          placeholder="e.g. 3.12"
          inputMode="decimal"
          className="mt-3"
        />
        <button
          type="button"
          className="mt-3 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-sm font-semibold text-[var(--on-primary)] disabled:opacity-60"
          onClick={() => void check()}
          disabled={busy}
        >
          Verify
        </button>

        {result ? (
          <p
            role="status"
            data-testid="verdict"
            className={`mt-3 text-sm font-semibold ${result.ok ? "text-[var(--success)]" : "text-[var(--danger)]"}`}
          >
            {result.ok
              ? "Verified — this seed produced the commitment published for the round."
              : (result.problem ?? "Not verified — the digest of this seed does not match the published commitment.")}
          </p>
        ) : null}
        {result && result.computed ? (
          <p className="mt-1 break-all font-mono text-xs text-[var(--text-muted)]" data-testid="computed">
            {result.computed}
          </p>
        ) : null}
        {result && result.ok && result.problem && !result.crashPointOk ? (
          <p role="alert" className="mt-2 text-sm text-[var(--danger)]">{result.problem}</p>
        ) : null}
        {result?.crashPointComputed ? (
          <p className="mt-2 text-sm" data-testid="crash-point-computed">
            Computed crash point: <strong className="tabular-nums">{result.crashPointComputed}×</strong>
            {result.crashPointPublished ? ` · published ${Number(result.crashPointPublished).toFixed(2)}×` : ""}
          </p>
        ) : null}
        {result?.crashPointOk === true ? (
          <p role="status" data-testid="crash-point-verdict" className="mt-1 text-sm font-semibold text-[var(--success)]">
            Crash point matches the revealed seed.
          </p>
        ) : result?.crashPointOk === false ? (
          <p role="alert" data-testid="crash-point-verdict" className="mt-1 text-sm font-semibold text-[var(--danger)]">
            Crash point does not match the revealed seed and round inputs.
          </p>
        ) : null}
      </Card>
    </PageFrame>
  );
}
