# MASTER OPENCODE PROMPT: ADMIN FINANCIAL SECURITY & STABILITY ARCHITECTURE

> **Purpose:** Comprehensive engineering specifications for securing platform administration, preserving financial ledger integrity, enforcing Role-Based Access Control (RBAC), automating financial reconciliation, and ensuring system stability under high throughput.

---

## 1. ADMIN AUTHENTICATION & ACCESS CONTROL ARCHITECTURE

### A. Role-Based Access Control (RBAC) Matrix

| Role | Wallet Adjustments | Withdrawal Approval | Financial Reports | User Bans | Admin Management |
|---|---|---|---|---|---|
| **SuperAdmin** | Requires Dual-Control | Over $5,000 | Full Access | Full Access | Full Access |
| **FinanceManager** | Up to $500 | Up to $5,000 | Full Access | Read-Only | None |
| **ComplianceOfficer** | None | Manual Audit Hold | Risk Logs Only | Full Access | None |
| **SupportAgent** | None | None | User History Only | Read-Only | None |

### B. Security & Authentication Requirements (`services/auth`, `services/admin-risk`)
1. **Multi-Factor Authentication (MFA/TOTP)**: Mandatory 6-digit TOTP (RFC 6238) for all admin account logins and critical financial actions.
2. **Network Isolation**: Admin portal (`apps/admin`) is restricted to internal VPN IP ranges or strict Nginx IP allowlists (`allow 10.0.0.0/8; deny all;`).
3. **Session Security**:
   - Admin JWT access tokens expire in **15 minutes**.
   - Token payload binds to client IP address and TLS fingerprint (`X-Forwarded-For` + User-Agent hash validation).
   - Any IP address shift immediately invalidates the active admin session.

---

## 2. FINANCIAL LEDGER RECONCILIATION & TREASURY SAFETY

### A. Automated Daily & Real-Time Balance Reconciliation (`services/wallet`)
Implement an automated background audit process running every 5 minutes and at end-of-day:

```typescript
// Double-Entry Ledger Equation Check
const totalDebits = await db.query("SELECT SUM(amount) FROM wallet.journal_lines WHERE amount < 0");
const totalCredits = await db.query("SELECT SUM(amount) FROM wallet.journal_lines WHERE amount > 0");

if (totalDebits.add(totalCredits).abs().gt("0.00000000")) {
  triggerEmergencyLedgerLock("LEDGER_IMBALANCE_DETECTED");
}
```

1. **Zero-Variance Audit Rule**: Net sum of all debit and credit journal lines across the platform MUST equal exactly `0.00000000`.
2. **Platform Solvency Verification**:
   - Total User Liabilities = `SUM(USER_MAIN balance) + SUM(USER_BONUS balance) + SUM(ESCROW_LOCK balance)`
   - Total Platform Assets = `Crypto Gateway Reserves + P2P Hub Collateral Pools`
   - If Assets < Liabilities, system fires `HIGH_SEVERITY_SOLVENCY_ALERT` to Grafana/Sentry and halts automated withdrawals.

### B. Dual-Control (Four-Eyes Principle) Approval Engine
- Any financial transaction, manual balance adjustment, or withdrawal approval exceeding threshold $T$ (e.g., $1,000 USD equivalent) requires **2 distinct admin approvals**:
  1. Initiating Admin creates pending request (`INITIATED`).
  2. Second Admin reviews diff and authorizes with TOTP key (`APPROVED`).
  3. Action executes atomically in `services/wallet`.

---

## 3. IMMUTABLE AUDIT LOGGING & COMPLIANCE SCHEMAS

### A. Cryptographic Hash-Chained Audit Logs (`DATABASE.md`)
Every administrative action creates an immutable, append-only log entry linked to the previous log entry's hash:

$$\text{LogHash}_n = \text{SHA256}(\text{LogHash}_{n-1} \parallel \text{AdminID} \parallel \text{Action} \parallel \text{PayloadJSON} \parallel \text{Timestamp})$$

```sql
CREATE TABLE admin.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sequence_number BIGSERIAL UNIQUE NOT NULL,
    admin_id UUID NOT NULL,
    ip_address INET NOT NULL,
    user_agent TEXT NOT NULL,
    action VARCHAR(100) NOT NULL, -- 'BALANCE_ADJUSTMENT', 'WITHDRAWAL_APPROVAL', 'USER_BAN', 'CONFIG_CHANGE'
    target_resource VARCHAR(50) NOT NULL,
    before_state JSONB,
    after_state JSONB,
    previous_hash VARCHAR(64) NOT NULL,
    current_hash VARCHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

---

## 4. SYSTEM STABILITY & HIGH AVAILABILITY (HA)

### A. Database Performance & Isolation
1. **PgBouncer Connection Pooling**: Transaction-mode pooling to handle spike concurrency up to 10,000 simultaneous connections.
2. **Read-Replica Query Offloading**: All heavy analytical queries, historical reporting, and admin dashboard charts read from read-only streaming replicas. Primary database connections are strictly reserved for low-latency write transactions (`wallet`, `game`).

### B. API Gateway Rate Limiting & Resiliency (`services/api-gateway`)
1. **Adaptive Rate Limiting**:
   - Public Endpoints (`/auth/login`): 10 req/min per IP.
   - Gameplay Endpoints (`/game/crash/bet`): 60 req/min per user.
   - Admin Endpoints (`/admin/*`): 120 req/min per IP.
2. **Circuit Breakers**: Wrap inter-service REST calls in circuit breakers (timeout: 2,000ms, reset timeout: 10,000ms, failure threshold: 50%).
3. **Graceful Degradation**: If secondary services (`history`, `vip`, `referral`) experience outages, core bet placement and wallet settlement remain operational.

---

## 5. DEFINITION OF DONE FOR ADMIN FINANCIAL SECURITY

1. **RBAC Isolation**: Support agents and compliance officers are programmatically blocked from triggering financial transactions or wallet balance edits.
2. **Ledger Reconciliation**: Automated 5-minute reconciliation cron completes cleanly with zero balance discrepancy across millions of simulated journal entries.
3. **Dual-Control Verification**: Withdrawals over threshold cannot be disbursed without two separate admin TOTP signatures.
4. **Audit Trail Verification**: Database hash-chain verification query confirms 100% integrity of admin action histories.
5. **High Load Stability**: Admin dashboard responds within < 200ms during simulated peak gameplay load without impacting core wallet throughput.
