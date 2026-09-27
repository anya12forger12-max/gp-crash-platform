# MASTER OPENCODE PROMPT: CUSTOM FINANCIAL INFRASTRUCTURE & RISK ENGINE

> **Scope:** Architecture, Microservices, Database Schemas, and Algorithmic Workflows for Cryptocurrency Routing, P2P Fiat Matchmaking Escrow, Double-Entry Ledger, Automated Risk Engine, and Multi-Tier Affiliate Micro-Distribution.

---

## 1. FINANCIAL INFRASTRUCTURE OVERVIEW

The custom financial system manages fund inflows, internal balance accounting, risk controls, and automated payouts through four primary microservices:

```
[ Inflow: Crypto RPC / P2P Fiat ]
             │
             ▼
    ┌─────────────────┐
    │ payment-crypto  │ ──► Blockchain Address Derivation & Block Confirmation
    │ payment-p2p     │ ──► Peer-to-Peer Order Matching & Escrow Locking
    └─────────────────┘
             │
             ▼
    ┌─────────────────┐
    │     wallet      │ ──► Double-Entry Ledger & Atomic Row Locking
    └─────────────────┘
             │
             ├───► [ game ] Wager Debit / Payout Credit
             ├───► [ admin-risk ] Withdrawal Velocity & Fraud Audit
             └───► [ referral ] Multi-Tier Commission Distribution
```

---

## 2. MICROSERVICE SPECIFICATIONS

### A. Crypto Routing Service (`services/payment-crypto`)
- **Address Derivation**: Derive unique deposit addresses per user using BIP-44 HD Wallet derivation paths (`m/44'/60'/0'/0/index` for EVM/USDT, `m/44'/0'/0'/0/index` for BTC, Solana pubkeys).
- **Blockchain Event Listeners**:
  - WebSockets / Polling RPC nodes for transaction detection.
  - Required confirmations: BTC (3 blocks), EVM/USDT (12 blocks), TRC-20 (20 blocks), Solana (31 slots finalized).
- **Re-org Protection**: Deposits are held in `PENDING_CONFIRMATION` status until required block depth is reached. If a re-org occurs, pending credits are automatically invalidated.
- **Automated Cold Sweep**: When derived user address balance exceeds threshold $T$, trigger background sweep transaction to Platform Cold Storage.

### B. P2P Fiat Matchmaking & Escrow Service (`services/payment-p2p`)
- **Order Book Matching Engine**:
  - `P2P_BUY` orders (user acquiring coins with fiat) and `P2P_SELL` orders (user cashing out coins for fiat).
  - Match maker and taker based on currency, payment method (UPI, IMPS, Bank Transfer, Wise), and order volume.
- **Escrow Locking Protocol**:
  1. Upon order match, `services/payment-p2p` issues `LOCK_ESCROW` call to `services/wallet`.
  2. Seller's coin balance is deducted from `USER_MAIN` and held in `ESCROW_LOCK` account.
  3. Buyer is given a **15-minute countdown window** to transfer fiat to Seller's verified bank details and upload Proof of Payment (image/receipt + reference number).
  4. Seller verifies receipt of fiat in their bank app and taps **Release Escrow**.
  5. `services/wallet` transfers coins from `ESCROW_LOCK` to Buyer's `USER_MAIN` account.
- **Dispute Resolution Engine**:
  - If Seller does not release within timer, or Buyer claims paid without receipt, order transitions to `DISPUTED`.
  - Admin compliance agent reviews bank statement uploads and manually triggers `RELEASE_ESCROW` or `CANCEL_ESCROW`.

### C. Double-Entry Internal Ledger Service (`services/wallet`)
- **Accounting Principles**: Every financial movement MUST create balanced debit and credit journal lines (`sum(debits) == sum(credits)`).
- **Account Types**:
  - `USER_MAIN` (Liability): User's available coin balance.
  - `USER_BONUS` (Liability): Promotional bonus balance.
  - `ESCROW_LOCK` (Liability): Coins locked in active P2P trade.
  - `PLATFORM_REVENUE` (Equity): Net house earnings.
  - `AFFILIATE_POOL` (Liability): Unclaimed referral commissions.
- **Concurrency Control**:
  - Balance updates enforce `SELECT balance FROM wallet_accounts WHERE user_id = $1 FOR UPDATE`.
  - Floating-point numbers are strictly forbidden. Use `NUMERIC(20,8)` in Postgres and `decimal.js` in Node.js.

### D. Automated Risk & Fraud Engine (`services/admin-risk`)
- **Withdrawal Risk Scoring**:
  - Every withdrawal request is evaluated against risk rules:
    1. **Velocity Check**: Total withdrawal volume in last 24h exceeds threshold (e.g., $1,000).
    2. **Wager Turnover Ratio**: Total wagers placed < $1.0 \times \text{total deposits}$ (anti-money laundering rule).
    3. **Device / Fingerprint Cluster**: Same `deviceId`, IP subnet, or canvas hash linked to > 2 active accounts.
    4. **Win Streak Anomalies**: Win rate standard deviation > $4\sigma$ from expected provably fair distribution.
- **Action Triggers**:
  - Risk Score < 30: **Auto-Approve** withdrawal immediately.
  - Risk Score 30-70: **Hold for Manual Review** in Admin Dashboard.
  - Risk Score > 70: **Freeze Account & Flag Multi-Account Cluster**.

### E. Multi-Tier Affiliate Distribution Engine (`services/referral`)
- **Micro-Percentage Commission Structure**:
  - Tier 1 (Direct Referrer): 5.0% of House Yield (or 0.5% of turnover).
  - Tier 2 (Secondary Referrer): 2.0% of House Yield.
  - Tier 3 (Tertiary Referrer): 0.5% of House Yield.
- **Settlement & Distribution**:
  - Triggered atomically upon every resolved game round (`game.round_settled` event).
  - Commission calculated using `decimal.js` and credited directly to referrer's `AFFILIATE_POOL` account.
  - Referrer can claim affiliate pool earnings to `USER_MAIN` at any time with zero withdrawal fee.

---

## 3. DATABASE SCHEMAS (`DATABASE.md`)

```sql
-- Crypto Deposit Addresses
CREATE TABLE payment.crypto_addresses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    chain VARCHAR(20) NOT NULL, -- 'BTC', 'ETH', 'TRX', 'SOL'
    address VARCHAR(128) NOT NULL UNIQUE,
    derivation_index INT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- P2P Orders & Escrow
CREATE TABLE payment.p2p_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    maker_id UUID NOT NULL,
    taker_id UUID,
    order_type VARCHAR(10) NOT NULL, -- 'BUY', 'SELL'
    coin_amount NUMERIC(20, 8) NOT NULL,
    fiat_amount NUMERIC(20, 2) NOT NULL,
    currency VARCHAR(10) NOT NULL, -- 'INR', 'USD', 'EUR'
    status VARCHAR(20) NOT NULL DEFAULT 'CREATED', -- 'CREATED', 'MATCHED', 'PAID', 'RELEASED', 'DISPUTED', 'CANCELLED'
    proof_image_url TEXT,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Double-Entry Ledger Accounts
CREATE TABLE wallet.ledger_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID, -- NULL for system accounts
    account_type VARCHAR(30) NOT NULL, -- 'USER_MAIN', 'USER_BONUS', 'ESCROW_LOCK', 'PLATFORM_REVENUE', 'AFFILIATE_POOL'
    currency VARCHAR(10) NOT NULL DEFAULT 'COIN',
    balance NUMERIC(20, 8) NOT NULL DEFAULT 0.00000000,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT balance_non_negative CHECK (balance >= 0)
);

-- Journal Entries
CREATE TABLE wallet.journal_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reference_type VARCHAR(30) NOT NULL, -- 'BET', 'WIN', 'DEPOSIT_CRYPTO', 'P2P_ESCROW', 'AFFILIATE_PAYOUT'
    reference_id UUID NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE wallet.journal_lines (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    journal_entry_id UUID NOT NULL REFERENCES wallet.journal_entries(id),
    account_id UUID NOT NULL REFERENCES wallet.ledger_accounts(id),
    amount NUMERIC(20, 8) NOT NULL, -- Positive for Credit, Negative for Debit
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Risk Rules & Flagged Accounts
CREATE TABLE risk.fraud_alerts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    alert_type VARCHAR(50) NOT NULL, -- 'MULTI_ACCOUNT', 'VELOCITY_BREACH', 'SUSPICIOUS_WIN_RATE'
    severity VARCHAR(10) NOT NULL, -- 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'
    details JSONB NOT NULL,
    resolved BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Affiliate Micro-Distribution
CREATE TABLE referral.commission_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    referrer_id UUID NOT NULL,
    referee_id UUID NOT NULL,
    round_id UUID NOT NULL,
    tier_level INT NOT NULL, -- 1, 2, 3
    commission_amount NUMERIC(20, 8) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

---

## 4. DEFINITION OF DONE FOR FINANCIAL ENGINE

1. **Crypto Routing**: Successfully detects testnet BTC/EVM/TRC20 deposits, waits for configured confirmations, and credits wallet ledger atomically.
2. **P2P Escrow Match**: Buyer matching locks seller funds in `ESCROW_LOCK`, releases upon payment confirmation, and handles dispute timer expiry cleanly.
3. **Double-Entry Integrity**: `SELECT SUM(amount) FROM wallet.journal_lines` equals `0.00000000` across all transactions.
4. **Concurrency Safety**: High-concurrency bet/cashout load tests demonstrate zero race conditions, double-spends, or negative balance errors.
5. **Risk Isolation**: Automated risk engine flags multi-account clusters and holds anomalous withdrawal requests for manual audit.
