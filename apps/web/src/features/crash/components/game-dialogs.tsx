import { useState } from "react";
import { Button, Dialog, Input } from "@gp/ui";
import { t } from "../../../i18n/index.js";
import { computeCrashPointBrowser, verifyServerSeed } from "../../fairness/verify.js";

/** Prompt 4 §11 — static how-to. Limits and RTP are server configuration, not UI values. */
export function RulesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title={t("prompt4.rulesTitle")}>
      <ol className="list-decimal space-y-2 pl-5 text-[var(--text-sm)] text-[var(--text-muted)]">
        <li>{t("prompt4.rule1")}</li>
        <li>{t("prompt4.rule2")}</li>
        <li>{t("prompt4.rule3")}</li>
        <li>{t("prompt4.rule4")}</li>
      </ol>
      <p className="mt-3 rounded-[var(--radius-input)] bg-[var(--surface-2)] p-3 text-[var(--text-xs)] text-[var(--text-muted)]">
        {t("prompt4.rulesNote")}
      </p>
    </Dialog>
  );
}

/**
 * Prompt 4 §11/§8 — verify the published commitment and recompute the crash
 * point from a revealed seed. Both checks run in this browser with Web Crypto;
 * neither decides an outcome or calls a betting endpoint.
 */
export function FairnessDialog({
  open,
  onClose,
  publishedHash,
}: {
  open: boolean;
  onClose: () => void;
  publishedHash?: string;
}) {
  const [seed, setSeed] = useState("");
  const [clientSeed, setClientSeed] = useState("");
  const [nonce, setNonce] = useState("1");
  const [result, setResult] = useState<"match" | "mismatch" | null>(null);
  const [crashPoint, setCrashPoint] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function verify() {
    setResult(null);
    setCrashPoint(null);
    setProblem(null);
    if (!publishedHash) {
      setProblem(t("prompt4.hashPending"));
      return;
    }
    const check = await verifyServerSeed(seed, publishedHash);
    if (check.problem) {
      setProblem(check.problem);
      return;
    }
    setResult(check.ok ? "match" : "mismatch");
    try {
      setCrashPoint(
        await computeCrashPointBrowser(seed, clientSeed, Number(nonce), 0.01),
      );
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "the crash point could not be computed");
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title={t("prompt4.fairnessTitle")}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <span className="text-[var(--text-xs)] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]">
            {t("prompt4.publishedHash")}
          </span>
          <code className="break-all rounded-[var(--radius-input)] bg-[var(--surface-2)] p-2 text-[var(--text-xs)]">
            {publishedHash || t("prompt4.hashPending")}
          </code>
        </div>
        <Input
          label={t("prompt4.revealedSeed")}
          value={seed}
          onChange={(event) => setSeed(event.target.value)}
          autoComplete="off"
        />
        <div className="grid grid-cols-2 gap-2">
          <Input
            label={t("prompt4.clientSeed")}
            value={clientSeed}
            onChange={(event) => setClientSeed(event.target.value)}
            autoComplete="off"
          />
          <Input
            label={t("prompt4.nonce")}
            value={nonce}
            inputMode="numeric"
            onChange={(event) => setNonce(event.target.value.replace(/[^\d]/g, ""))}
          />
        </div>
        <Button type="button" onClick={() => void verify()} disabled={!seed.trim()}>
          {t("prompt4.verifySeed")}
        </Button>
        {problem ? <p role="alert" className="text-[var(--text-sm)] text-[var(--warning)]">{problem}</p> : null}
        {result === "match" ? (
          <p role="status" className="text-[var(--text-sm)] font-bold text-[var(--success)]">
            {t("prompt4.seedMatches")}
          </p>
        ) : null}
        {result === "mismatch" ? (
          <p role="alert" className="text-[var(--text-sm)] font-bold text-[var(--danger)]">
            {t("prompt4.seedMismatch")}
          </p>
        ) : null}
        {crashPoint ? (
          <p role="status" className="tabular-nums text-[var(--text-sm)] font-bold text-[var(--text)]">
            {t("prompt4.computedCrash")}: {crashPoint}×
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
