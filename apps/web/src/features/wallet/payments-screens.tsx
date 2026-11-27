import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Button, Card, CopyField, ErrorState, InlineMessage, LoadingState, SectionTitle, Select } from "@gp/ui";
import { endpoints } from "../../api/client.js";

type IssuedDeposit = {
  paymentId: string;
  address: string;
  qrData: string;
  requiredConfirmations: number;
  coin: string;
  network: string;
};

export function CryptoDepositScreen() {
  const navigate = useNavigate();
  const [coin, setCoin] = useState("USDT");
  const [network, setNetwork] = useState("TRC20");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deposit, setDeposit] = useState<IssuedDeposit | null>(null);

  const changeCoin = (next: string) => {
    setCoin(next);
    setDeposit(null);
    setError(null);
  };

  const changeNetwork = (next: string) => {
    setNetwork(next);
    setDeposit(null);
    setError(null);
  };

  const fetchAddress = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await endpoints.depositCrypto({ coin, network });
      // Freeze the pair used for this address. Changing either selector clears
      // the deposit so the warning can never describe a different network.
      setDeposit({ ...r, coin, network });
    } catch (e) { setError(e instanceof Error ? e.message : "Could not create deposit"); }
    finally { setBusy(false); }
  };

  return (
    <div className="flex flex-col gap-4 p-3">
      <SectionTitle>Crypto deposit</SectionTitle>
      <Card className="flex flex-col gap-3 p-4">
        <div className="grid grid-cols-2 gap-2">
          <Select label="Coin" value={coin} onChange={changeCoin} disabled={deposit !== null} options={["USDT", "BTC", "ETH", "SOL"].map((c) => ({ value: c, label: c }))} />
          <Select label="Network" value={network} onChange={changeNetwork} disabled={deposit !== null} options={["TRC20", "ERC20", "BEP20", "SOL"].map((n) => ({ value: n, label: n }))} />
        </div>
        {!deposit ? (
          <Button fullWidth size="lg" loading={busy} onClick={() => void fetchAddress()}>Get deposit address</Button>
        ) : (
          <>
            <CopyField label={`Send only ${deposit.coin} on ${deposit.network}`} value={deposit.address} />
            <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
              Network warning: send only {deposit.coin} on {deposit.network}. Requires {deposit.requiredConfirmations} confirmations.
            </p>
            <p className="rounded-lg bg-[var(--surface-2)] p-2 text-[var(--text-sm)]">Waiting for deposit…</p>
            <Button fullWidth onClick={() => navigate(`/payments/${deposit.paymentId}`)}>View payment status</Button>
          </>
        )}
      </Card>
      {error ? <ErrorState message={error} onRetry={() => void fetchAddress()} /> : null}
    </div>
  );
}

/** Fiat deposit sanity bound; mirrors the platform-wide max bet cap. */
const FIAT_DEPOSIT_MAX = 1_000_000;

export function FiatDepositScreen() {
  const navigate = useNavigate();
  const [amount, setAmount] = useState("100");
  const [provider, setProvider] = useState("p2p");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paymentId, setPaymentId] = useState<string | null>(null);

  const amountValid = useMemo(() => {
    const n = Number(amount);
    return Number.isFinite(n) && n > 0 && n <= FIAT_DEPOSIT_MAX;
  }, [amount]);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await endpoints.depositFiat({ amount, provider });
      setPaymentId(r.paymentId);
      // in-app browser outside the APK; new tab inside it during dev
      window.open(r.redirectUrl, "_blank");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not create deposit"); }
    finally { setBusy(false); }
  };

  return (
    <div className="flex flex-col gap-4 p-3">
      <SectionTitle>Fiat deposit</SectionTitle>
      <Card className="flex flex-col gap-3 p-4">
        <input
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
          aria-label="Amount"
          className="gp-input h-12 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3"
        />
        <Select label="Provider" value={provider} onChange={setProvider} options={[{ value: "p2p", label: "P2P" }, { value: "upi", label: "UPI" }]} />
        <Button fullWidth size="lg" loading={busy} disabled={!amount || !amountValid} onClick={() => void create()}>
          Continue to provider
        </Button>
        {paymentId ? (
          <Button fullWidth variant="ghost" onClick={() => navigate(`/payments/${paymentId}`)}>Check status</Button>
        ) : null}
      </Card>
      {error ? <ErrorState message={error} onRetry={() => void create()} /> : null}
    </div>
  );
}

export function WithdrawScreen() {
  const navigate = useNavigate();
  const [amount, setAmount] = useState("10");
  const [destination, setDestination] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  /** Withdrawal bounds: minimum 1.00000000, maximum 1000000.00000000. */
  const WITHDRAW_MIN = 1;
  const WITHDRAW_MAX = 1_000_000;

  const amountValid = useMemo(() => {
    const n = Number(amount);
    return Number.isFinite(n) && n >= WITHDRAW_MIN && n <= WITHDRAW_MAX;
  }, [amount]);

  if (paymentId) {
    return (
      <div className="flex flex-col gap-4 p-3">
        <SectionTitle>Withdrawal</SectionTitle>
        <Card className="flex flex-col gap-3 p-4">
          <p className="text-[var(--text-base)] font-semibold">
            {status === "awaiting_approval" ? "Pending approval" : "Withdrawal submitted"}
          </p>
          <p className="text-[var(--text-sm)] text-[var(--text-muted)]">Status: {status}</p>
          <Button fullWidth onClick={() => navigate(`/payments/${paymentId}`)}>View payment status</Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-3">
      <SectionTitle>Withdraw</SectionTitle>
      <Card className="flex flex-col gap-3 p-4">
        <input
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
          aria-label="Amount"
          className="gp-input h-12 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3"
        />
        <input
          value={destination}
          onChange={(e) => setDestination(e.target.value)}
          placeholder="Destination address / account"
          aria-label="Destination"
          className="gp-input h-12 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3"
        />
        {!confirming ? (
          <Button fullWidth size="lg" disabled={!amount || !destination.trim() || !amountValid} onClick={() => setConfirming(true)}>
            Review
          </Button>
        ) : (
          <>
            <p className="rounded-lg bg-[var(--surface-2)] p-2 text-[var(--text-sm)]">
              Withdraw {amount} to {destination}
            </p>
            <div className="flex gap-2">
              <Button variant="ghost" className="flex-1" onClick={() => setConfirming(false)}>Back</Button>
              <Button
                className="flex-1"
                loading={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const r = await endpoints.createWithdrawal({ method: "crypto", amount, destination: { address: destination } });
                    setPaymentId(r.paymentId);
                    setStatus(r.status);
                  } catch (e) { setError(e instanceof Error ? e.message : "Withdrawal failed"); }
                  finally { setBusy(false); }
                }}
              >
                Confirm
              </Button>
            </div>
          </>
        )}
      </Card>
      {error ? <ErrorState message={error} onRetry={() => setError(null)} /> : null}
    </div>
  );
}

export function PaymentStatusScreen() {
  const navigate = useNavigate();
  const { id = "" } = useParams<{ id: string }>();
  const [payment, setPayment] = useState<{
    id: string; direction: string; method: string; currency: string; amount: string;
    status: string; provider: string; txHash?: string; confirmations: number;
    createdAt: string; updatedAt: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const paymentRef = useRef<typeof payment>(null);
  paymentRef.current = payment;

  useEffect(() => {
    if (!id) return;
    let stop = false;
    let attempts = 0;
    const control: { timer?: ReturnType<typeof setInterval> } = {};
    const MAX_ATTEMPTS = 60; // ~5 minutes of polling before giving up
    const isFinal = (status?: string) => ["completed", "rejected", "failed"].includes(status ?? "");
    const poll = async () => {
      if (stop) return;
      attempts += 1;
      try {
        const r = await endpoints.paymentStatus(id);
        if (stop) return;
        setPayment(r);
        setError(null);
        if (isFinal(r.status)) {
          stop = true;
          if (control.timer) clearInterval(control.timer);
        }
      } catch (e) {
        // A transient poll failure must not replace the last known status or
        // stop the sequence; surface it inline and keep polling.
        if (!stop) setError(e instanceof Error ? e.message : "Could not load payment");
      }
      if (stop || attempts >= MAX_ATTEMPTS) {
        if (control.timer) clearInterval(control.timer);
      }
    };
    void poll();
    control.timer = setInterval(() => {
      if (stop) return;
      if (isFinal(paymentRef.current?.status)) {
        stop = true;
        if (control.timer) clearInterval(control.timer);
        return;
      }
      void poll();
    }, 5000);
    return () => {
      stop = true;
      if (control.timer) clearInterval(control.timer);
    };
  }, [id, retryKey]);

  if (!payment) {
    return error ? (
      <ErrorState message={error} onRetry={() => { setError(null); setRetryKey((k) => k + 1); }} />
    ) : (
      <LoadingState label="Loading payment status…" rows={3} />
    );
  }

  return (
    <div className="flex flex-col gap-4 p-3">
      <SectionTitle>Payment status</SectionTitle>
      {error ? (
        <InlineMessage tone="error" className="rounded-[var(--radius-input)] bg-[color-mix(in_srgb,var(--danger)_15%,transparent)] px-3 py-2">
          <span>{error} — showing the last known status.</span>{" "}
          <Button variant="ghost" size="sm" onClick={() => { setError(null); setRetryKey((k) => k + 1); }}>
            Retry now
          </Button>
        </InlineMessage>
      ) : null}
      <Card className="flex flex-col gap-2 p-4">
        <Row label="Amount" value={`${payment.amount} ${payment.currency}`} />
        <Row label="Method" value={payment.method} />
        <Row label="Status" value={payment.status} />
        <Row label="Confirmations" value={String(payment.confirmations)} />
        <Row label="Provider" value={payment.provider} />
        {payment.txHash ? <Row label="Tx hash" value={<code className="truncate text-[var(--text-xs)]">{payment.txHash}</code>} /> : null}
        <Row label="Created" value={new Date(payment.createdAt).toLocaleString()} />
      </Card>
      <Button fullWidth variant="ghost" onClick={() => navigate("/wallet")}>Back to wallet</Button>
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
