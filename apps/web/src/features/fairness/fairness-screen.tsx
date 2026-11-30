import { useEffect, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { useSelector } from "react-redux";
import { Card, Dialog, InlineMessage } from "@gp/ui";

import type { RootState } from "../../app/store.js";
import { endpoints } from "../../api/client.js";
import { verifyRound, verifyServerSeed } from "./verify.js";

interface Verdict {
  ok: boolean;
  /** the digest this browser computed from the supplied seed */
  computed?: string;
  problem?: string;
  /** present when the round's crash point was also recomputed */
  computedCrashPoint?: string;
  hmac?: string;
  bits?: string;
  commitmentOk?: boolean;
  crashPointOk?: boolean;
}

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
 * recomputes the digest here in their own browser. For a settled round the page
 * now also recomputes the crash point from the revealed seed, client seed, nonce and
 * configured house edge, and compares it with the published result. The computation
 * happens entirely client-side -- there is no "verify" endpoint to ask, because
 * asking the operator whether the operator is honest proves nothing.
 */
export function FairnessScreen() {
  const { roundId } = useParams();
  const location = useLocation();
  // The commitment is disclosed by the *history* surface before the seed is
  // revealed: a navigation state from the round detail sheet, or the hash the
  // reconnect snapshot already stored for this round. Hashing the seed learned
  // from `/fairness/verify/:roundId` would be circular and prove nothing.
  const historicalCommitment = useSelector((s: RootState) =>
    s.session.recentRounds.find((r) => r.roundId === roundId)?.serverSeedHash,
  );
  const prefilled = (location.state as { commitment?: string } | null)?.commitment ?? historicalCommitment;
  const [seed, setSeed] = useState("");
  const [commitment, setCommitment] = useState(prefilled ?? "");
  const [clientSeed, setClientSeed] = useState("");
  const [nonce, setNonce] = useState("0");
  const [houseEdge, setHouseEdge] = useState("0.01");
  const [publishedCrashPoint, setPublishedCrashPoint] = useState("");
  const [result, setResult] = useState<Verdict | null>(
    roundId && !prefilled
      ? { ok: false, problem: "this round's pre-play commitment is unavailable here; open it from recent rounds or bet history" }
      : null,
  );
  const [busy, setBusy] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasted, setPasted] = useState("");

  // A direct link can open before the reconnect snapshot has delivered history.
  // Fill the disclosed commitment in as soon as it arrives, but never overwrite
  // a value the player fetched or pasted themselves.
  useEffect(() => {
    if (!prefilled || commitment) return;
    setCommitment(prefilled);
    setResult((current) => current?.problem?.startsWith("this round's pre-play commitment") ? null : current);
  }, [prefilled, commitment]);

  // The house edge is configuration, not a constant copied into the client. The
  // verifier asks the public rules endpoint so an operator change cannot make the
  // browser reject honest rounds with an outdated formula.
  useEffect(() => {
    let stop = false;
    void endpoints.gameRules()
      .then((rules) => { if (!stop) setHouseEdge(rules.rtp.houseEdge); })
      .catch(() => {
        // The default below is still shown explicitly as an assumption; failure
        // to load configuration never turns into a silent pass.
      });
    return () => { stop = true; };
  }, []);

  // A round deep link carries the revealed inputs. The commitment is *not* taken
  // from the reveal: it must be the one recorded before the round, supplied by
  // history state or pasted by the player, or it is not evidence.
  useEffect(() => {
    if (!roundId) return;
    let stop = false;
    void endpoints.fairnessVerify(roundId)
      .then((round) => {
        if (stop) return;
        setSeed(round.serverSeed ?? "");
        setClientSeed(round.clientSeed);
        setNonce(String(round.nonce));
        setPublishedCrashPoint(round.crashPoint ?? "");
        if (!round.serverSeed) {
          setResult({ ok: false, problem: "the server seed for this round has not been revealed yet" });
        }
      })
      .catch(() => {
        if (!stop) setResult({ ok: false, problem: "round details could not be loaded" });
      });
    return () => { stop = true; };
  }, [roundId]);

  // Reads the commitment the server published for the current round, so a player can
  // record it *before* the reveal rather than after.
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
      if (publishedCrashPoint.trim() && clientSeed.trim()) {
        const verdict = await verifyRound({
          serverSeed: seed,
          clientSeed,
          nonce,
          houseEdge,
          expectedCommitment: commitment,
          expectedCrashPoint: publishedCrashPoint,
        });
        setResult({
          ok: verdict.ok,
          computed: verdict.computed?.commitment,
          problem: verdict.problem,
          computedCrashPoint: verdict.computed?.crashPoint,
          hmac: verdict.computed?.hmac,
          bits: verdict.computed?.bits,
          commitmentOk: verdict.commitmentOk,
          crashPointOk: verdict.crashPointOk,
        });
      } else {
        const verdict = await verifyServerSeed(seed, commitment);
        setResult({
          ok: verdict.ok,
          computed: verdict.computed || undefined,
          problem: verdict.problem,
        });
      }
    } catch (err) {
      setResult({ ok: false, problem: err instanceof Error ? err.message : "the check could not run" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto w-full max-w-2xl p-4" aria-labelledby="fairness-heading">
      <h1 id="fairness-heading" className="text-xl font-bold text-[var(--text-2xl)]">
        Provably fair
      </h1>
      <p className="mt-2 text-sm text-[var(--text-muted)]">
        Before each round the server commits to a seed by publishing its SHA-256 digest. It cannot change
        the seed afterwards without the digest changing. When the round ends the seed is revealed, and
        you can check the two agree. For a settled round you can also recompute its crash point. Every
        digest and multiplier here is calculated in your browser.
      </p>
      {roundId ? (
        <p className="mt-2 text-xs text-[var(--text-muted)]">
          Verifying round <code className="font-mono">{roundId}</code>. Enter that round&rsquo;s revealed
          server seed and the commitment recorded before it settled.
        </p>
      ) : null}

      <Card className="mt-4 p-4">
        <h2 className="text-sm font-semibold text-[var(--text-2xl)]">1. Record the published commitment</h2>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          Do this before the round settles. A commitment copied afterwards is not evidence of anything.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {roundId ? null : (
            <button
              type="button"
              className="gp-pressable gp-focus-ring inline-flex min-h-11 items-center rounded-lg bg-[var(--primary)] px-3 text-sm font-semibold text-[var(--on-primary)] disabled:opacity-60"
              onClick={() => void loadCommitment()}
              disabled={busy}
            >
              Fetch the current round&rsquo;s commitment
            </button>
          )}
          <button
            type="button"
            className="gp-pressable gp-focus-ring inline-flex min-h-11 items-center rounded-lg border border-[var(--border)] px-3 text-sm disabled:opacity-60"
            onClick={() => {
              setPasted("");
              setPasteOpen(true);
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
        <h2 className="text-sm font-semibold text-[var(--text-2xl)]">2. Verify the revealed seed</h2>
        <label className="mt-2 block text-xs text-[var(--text-muted)]" htmlFor="revealed-seed">
          Revealed server seed
        </label>
        <input
          id="revealed-seed"
          data-testid="revealed-seed"
          className="gp-input mt-1 h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 font-mono text-sm"
          value={seed}
          onChange={(e) => setSeed(e.target.value)}
          placeholder="the seed revealed for that round"
          autoComplete="off"
          spellCheck={false}
        />
        <label className="mt-3 block text-xs text-[var(--text-muted)]" htmlFor="expected-commitment">
          Commitment recorded above
        </label>
        <input
          id="expected-commitment"
          data-testid="expected-commitment"
          className="gp-input mt-1 h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 font-mono text-sm"
          value={commitment}
          onChange={(e) => setCommitment(e.target.value)}
          placeholder="64-character SHA-256 hex"
          autoComplete="off"
          spellCheck={false}
        />
      </Card>

      <Card className="mt-4 p-4">
        <h2 className="text-sm font-semibold text-[var(--text-2xl)]">3. Recompute the crash point</h2>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          Optional for a seed-only check. Fill these in for a settled round to verify that the revealed
          seed actually produced the published result:
          <code className="mx-1">HMAC-SHA256(serverSeed, clientSeed:nonce)</code>
          , first 52 bits, then the configured house-edge formula.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block text-xs text-[var(--text-muted)]" htmlFor="round-client-seed">
            Round client seed
            <input
              id="round-client-seed"
              data-testid="round-client-seed"
              className="gp-input mt-1 h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 font-mono text-sm"
              value={clientSeed}
              onChange={(e) => setClientSeed(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label className="block text-xs text-[var(--text-muted)]" htmlFor="round-nonce">
            Nonce
            <input
              id="round-nonce"
              data-testid="round-nonce"
              inputMode="numeric"
              className="gp-input mt-1 h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 font-mono text-sm"
              value={nonce}
              onChange={(e) => setNonce(e.target.value.replace(/[^\d]/g, ""))}
              autoComplete="off"
            />
          </label>
          <label className="block text-xs text-[var(--text-muted)]" htmlFor="house-edge">
            House edge
            <input
              id="house-edge"
              data-testid="house-edge"
              inputMode="decimal"
              className="gp-input mt-1 h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 font-mono text-sm"
              value={houseEdge}
              onChange={(e) => setHouseEdge(e.target.value)}
              autoComplete="off"
            />
          </label>
          <label className="block text-xs text-[var(--text-muted)]" htmlFor="published-crash-point">
            Published crash point
            <input
              id="published-crash-point"
              data-testid="published-crash-point"
              inputMode="decimal"
              className="gp-input mt-1 h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 font-mono text-sm"
              value={publishedCrashPoint}
              onChange={(e) => setPublishedCrashPoint(e.target.value)}
              placeholder="e.g. 2.03"
              autoComplete="off"
            />
          </label>
        </div>
        <button
          type="button"
          className="gp-pressable gp-focus-ring mt-3 inline-flex min-h-11 items-center rounded-lg bg-[var(--primary)] px-3 text-sm font-semibold text-[var(--on-primary)] disabled:opacity-60"
          onClick={() => void check()}
          disabled={busy}
        >
          Verify
        </button>

        {result ? (
          <InlineMessage
            role="status"
            data-testid="verdict"
            tone={result.ok ? "success" : "error"}
            className="mt-3"
          >
            {result.ok
              ? result.computedCrashPoint
                ? `Verified — the seed matches the commitment and recomputes to ${result.computedCrashPoint}×.`
                : "Verified — this seed produced the commitment published for the round."
              : (result.problem ?? "Not verified — the digest of this seed does not match the published commitment.")}
          </InlineMessage>
        ) : null}
        {result?.computed ? (
          <p className="mt-1 break-all font-mono text-xs text-[var(--text-muted)]" data-testid="computed">
            {result.computed}
          </p>
        ) : null}
        {result?.computedCrashPoint ? (
          <div className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs" data-testid="round-recomputation">
            <p className="font-semibold text-[var(--text-2xl)]">Recomputed from the revealed inputs</p>
            <p className="mt-1 break-all font-mono text-[var(--text-muted)]" data-testid="computed-crash">
              {result.computedCrashPoint}× · commitment {result.commitmentOk ? "matches" : "differs"} · crash point {result.crashPointOk ? "matches" : "differs"}
            </p>
            {result.hmac && result.bits ? (
              <p className="mt-1 break-all font-mono text-[var(--text-muted)]">
                HMAC {result.hmac} · bits {result.bits}
              </p>
            ) : null}
          </div>
        ) : null}
      </Card>

      <Dialog
        open={pasteOpen}
        onClose={() => setPasteOpen(false)}
        title="Paste the published commitment"
        actions={
          <>
            <button
              type="button"
              className="gp-pressable gp-focus-ring inline-flex min-h-11 items-center rounded-lg border border-[var(--border)] px-3 text-sm"
              onClick={() => setPasteOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="use-pasted-commitment"
              className="gp-pressable gp-focus-ring inline-flex min-h-11 items-center rounded-lg bg-[var(--primary)] px-3 text-sm font-semibold text-[var(--on-primary)] disabled:opacity-60"
              onClick={() => {
                const value = pasted.trim();
                if (value) setCommitment(value);
                setPasteOpen(false);
              }}
              disabled={!pasted.trim()}
            >
              Use commitment
            </button>
          </>
        }
      >
        <label className="block text-xs text-[var(--text-muted)]" htmlFor="pasted-commitment">
          Published commitment
          <input
            id="pasted-commitment"
            data-testid="pasted-commitment"
            className="gp-input mt-1 h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 font-mono text-sm"
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="mt-2 text-xs text-[var(--text-muted)]">
          Only paste a hash you recorded before the round settled. A hash copied afterwards cannot prove the outcome.
        </p>
      </Dialog>
    </section>
  );
}
