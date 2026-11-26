# Payment Gateway Licensing & Compliance

**Document Version:** 1.0  
**Document Status:** Draft — Pending Legal Review  
**Application:** NeonVegas Gaming Platform  
**Application Owner:** [Legal Name of Individual / Company]  
**Component:** Services/Payment (`services/payment`)

---

## IMPORTANT NOTICE

This document is a **template only**. It has not been reviewed by qualified legal counsel or a payments compliance specialist and is not suitable for production use without legal review and adaptation to your jurisdiction, business model, and applicable laws. Using this document without legal review may create legal exposure, including regulatory penalties, payment gateway termination, and criminal liability.

---

## 1. PURPOSE

This document defines the payment gateway licensing and compliance requirements that must be satisfied **before** the NeonVegas gaming platform processes any real-money payment — whether cryptocurrency deposits/withdrawals or fiat deposits/withdrawals.

Item 9 of the Financial Regulation section requires:

> **Ensure compliance with local payment gateway licensing requirements for online transactions.**

This document records the controls, disclosures, and operational controls required to meet that requirement.

---

## 2. SCOPE

This document applies to all payment-related surfaces in the NeonVegas platform:

| Surface | Endpoint | Description |
|---------|----------|-------------|
| Crypto Deposit | `POST /v1/payments/deposit/crypto` | Player deposits cryptocurrency to a derived address |
| Fiat Deposit | `POST /v1/payments/deposit/fiat` | Player deposits fiat via a payment gateway (P2P) |
| Withdrawal | `POST /v1/payments/withdraw` | Player withdraws funds (crypto or fiat) |
| Crypto Webhook | `POST /v1/payments/webhook/crypto` | Provider webhook confirming on-chain settlement |
| Fiat Webhook | `POST /v1/payments/webhook/fiat` | Provider webhook confirming fiat settlement |
| Payment History | `GET /v1/payments`, `GET /v1/payments/:id` | Player payment history |

All of the above involve movement of money and therefore require payment gateway licensing where applicable.

---

## 3. LICENSING REQUIREMENTS BY JURISDICTION

Before processing any real-money payment, the operator must determine which jurisdictions it serves and obtain the applicable payment gateway licences. Common licensing regimes include:

| Jurisdiction / Region | Typical Licence / Regulator | Typical Requirements |
|-----------------------|----------------------------|----------------------|
| India | RBI authorisation (PPI, PA, or PSP licence) under the Payment and Settlement Systems Act, 2007 | Minimum net worth, fit-and-proper promoters, data localisation, grievance redressal, audit |
| European Union | PSD2 / EMI licence (national competent authority) | Capital requirements, safeguarding of customer funds, AML/CTF, PSD2 SCA |
| United Kingdom | FCA authorisation (EMI or PSP) | Capital adequacy, safeguarding, AML/CTF, complaints handling |
| United States | State money transmitter licences (NMLS), federal MSB registration (FinCEN) | State-by-state bonding, background checks, BSA/AML programme |
| Singapore | MAS licence under the Payment Services Act | Capital requirements, safeguarding, AML/CTF, technology risk management |
| European Economic Area | PCI-DSS (for card processing) | Card data protection, quarterly scans, annual SAQ |
| Global (card networks) | PCI-DSS compliance (merchant or PSP) | SAQ A / A-EP / D, vulnerability scanning, staff training |

> **Note:** The table above is illustrative. Licensing obligations vary by jurisdiction, payment method, transaction volume, and whether the operator acts as a payment facilitator, merchant, or intermediary. Qualified legal counsel must be engaged for each jurisdiction served.

---

## 4. PAYMENT CARD INDUSTRY DATA SECURITY STANDARD (PCI-DSS)

If the platform accepts, processes, stores, or transmits payment card data:

| Requirement | Description | Status |
|-------------|-------------|--------|
| **PCI-DSS SAQ** | Complete the applicable Self-Assessment Questionnaire (typically SAQ A or A-EP for merchants using hosted payment pages) | ☐ Pending |
| **Quarterly Vulnerability Scan** | ASV (Approved Scanning Vendor) scan of public-facing payment infrastructure | ☐ Pending |
| **Annual Attestation** | Attestation of Compliance (AoC) submitted to acquiring bank / payment processor | ☐ Pending |
| **Card Data Non-Retention** | The platform must not store full PAN, CVV, or magnetic stripe data | ☐ Implemented (tokenisation only) |
| **Encryption in Transit** | TLS 1.2+ for all payment API endpoints | ☐ Implemented (TLS termination at gateway) |
| **Encryption at Rest** | Cardholder data encrypted at rest if stored | ☐ N/A (no card data stored) |

> The payment service (`services/payment`) does **not** store full PAN, CVV, or magnetic stripe data. Cardholder data, if any, is handled exclusively by the licensed payment gateway provider; this platform receives only payment status webhooks and references.

---

## 5. ANTI-MONEY LAUNDERING (AML) & KYC REQUIREMENTS

Payment processing triggers AML/KYC obligations in most jurisdictions. The payment service integrates with:

| Control | Implementation | Status |
|---------|---------------|--------|
| **Customer Identification** | User registration collects username, email, phone | ☐ Implemented (basic) |
| **Enhanced Due Diligence** | High-value or high-frequency deposits/withdrawals trigger manual review | ☐ Pending |
| **Transaction Monitoring** | Withdrawal velocity threshold (`WITHDRAW_REVIEW_THRESHOLD`) flags large withdrawals | ☐ Implemented (default 1000) |
| **Suspicious Activity Reporting** | Flagged withdrawals route to admin-risk review queue | ☐ Implemented (admin-risk service) |
| **Record Retention** | Payment records retained for regulatory audit periods | ☐ Pending (retention period TBD by counsel) |

> **Withdrawal Review Threshold:** Withdrawals at or above `WITHDRAW_REVIEW_THRESHOLD` (default `"1000"`) are assigned status `awaiting_approval` and require admin-risk approval before funds are debited. See `services/payment/src/payment.ts` `withdrawalStatus()` and `services/payment/src/app.ts` withdrawal handler.

---

## 6. PAYMENT PROVIDER DUE DILIGENCE

Before integrating any payment gateway or processor, the operator must:

| Check | Description | Status |
|-------|-------------|--------|
| **Licence Verification** | Confirm the provider holds a valid payment licence in the jurisdictions it serves | ☐ Pending |
| **Contract Review** | Review terms of service, pricing, chargeback policy, and termination clauses | ☐ Pending |
| **Security Review** | Confirm PCI-DSS compliance status and security certifications (SOC 2, ISO 27001) | ☐ Pending |
| **Webhook Signature Verification** | HMAC-SHA256 signed webhooks required (implemented in `verifyWebhookSignature`) | ☐ Implemented |
| **Idempotency** | Idempotency keys prevent double-processing of provider callbacks | ☐ Implemented (`idempotency_key` on payments) |
| **Address Verification** | Deposit address returned to client is verified against the address reported in webhook | ☐ Implemented (`depositAddressMatches`) |

---

## 7. ENVIRONMENT CONFIGURATION

The payment service requires the following environment variables for payment gateway integration. These must be set in `.env` (never committed):

| Variable | Description | Required | Example |
|----------|-------------|----------|---------|
| `CRYPTO_WEBHOOK_SECRET` | HMAC secret shared with the crypto payment provider's webhook sender | Yes (for crypto deposits) | `sk_live_...` |
| `FIAT_WEBHOOK_SECRET` | HMAC secret shared with the fiat payment provider's webhook sender | Yes (for fiat deposits) | `sk_live_...` |
| `WITHDRAW_REVIEW_THRESHOLD` | Withdrawal amount at or above which manual review is required | No (default `"1000"`) | `"5000"` |
| `CRYPTO_CONFIRMATIONS` | Required blockchain confirmations per network | No (defaults) | `"BTC:3,ETH:12,TRX:20,SOL:31"` |
| `WALLET_URL` | Internal wallet service URL for credit/debit | Yes (for real-money) | `http://wallet:3002` |

Add these to `.env` before enabling real-money payment processing:

```bash
# Payment gateway credentials (obtain from your licensed provider)
CRYPTO_WEBHOOK_SECRET=sk_live_your_crypto_webhook_secret
FIAT_WEBHOOK_SECRET=sk_live_your_fiat_webhook_secret

# Withdrawal review threshold (amount in currency minor units)
WITHDRAW_REVIEW_THRESHOLD=5000

# Block confirmation requirements per network
CRYPTO_CONFIRMATIONS=BTC:3,ETH:12,TRX:20,SOL:31

# Wallet service URL
WALLET_URL=http://wallet:3002
```

---

## 8. RUNTIME VALIDATION

The payment service performs the following runtime checks:

1. **Webhook Signature Verification:** Every crypto and fiat webhook is verified using HMAC-SHA256 with the provider-specific secret. Unsigned or incorrectly signed webhooks are rejected with `401 UNAUTHORIZED` and **never** credited.

2. **Webhook Deduplication:** Every webhook event ID is recorded. Replays of the same event ID return `200 OK` with `processed: false` without crediting.

3. **Deposit Address Verification:** The deposit address reported in a webhook is compared against the address issued for that payment ID. Mismatches are rejected with `address_mismatch` and never credited.

4. **Confirmation Threshold:** Deposits are only credited after the required number of blockchain confirmations is reached. Below-threshold deposits remain `pending`.

5. **Withdrawal Review:** Withdrawals at or above `WITHDRAW_REVIEW_THRESHOLD` are held in `awaiting_approval` and require manual admin approval before funds are debited.

6. **Amount Discrepancy Detection:** Deposits where the amount received differs from the amount requested are logged as warnings and credited only at the received amount (the amount actually confirmed on-chain).

---

## 9. OPERATIONAL CONTROLS

| Control | Description | Frequency |
|---------|-------------|-----------|
| **Payment Reconciliation** | Compare payment ledger against provider settlement reports | Daily |
| **Webhook Log Review** | Review failed or duplicate webhook events | Weekly |
| **Withdrawal Review** | Review all `awaiting_approval` withdrawals | Daily |
| **Licence Renewal** | Confirm payment gateway licences remain valid | Annually |
| **PCI-DSS Scan** | Quarterly ASV vulnerability scan (if processing cards) | Quarterly |
| **Access Review** | Review admin-access to payment routes and admin-risk dashboard | Quarterly |

---

## 10. IMPLEMENTATION STATUS

| Control | Status | File |
|---------|--------|------|
| Webhook signature verification | Implemented | `services/payment/src/payment.ts` (`verifyWebhookSignature`) |
| Webhook deduplication | Implemented | `services/payment/src/app.ts` (`recordWebhook`) |
| Deposit address verification | Implemented | `services/payment/src/app.ts` (`depositAddressMatches`) |
| Confirmation threshold | Implemented | `services/payment/src/app.ts` (`isFullyConfirmed`) |
| Withdrawal review threshold | Implemented | `services/payment/src/app.ts` (`withdrawalStatus`) |
| Amount discrepancy detection | Implemented | `services/payment/src/app.ts` (webhook handler) |
| Payment gateway env vars | Documented | `docs/legal/payment-gateway-compliance.md` (this file) |
| Payment gateway licence | **Pending** — obtain before real-money processing | Legal counsel |
| PCI-DSS compliance | **Pending** — if processing card payments | QSA / ASV |
| AML/KYC integration | **Pending** — integrate with identity verification provider | Engineering |
| Payment reconciliation process | **Pending** — operational procedure | Operations |

---

## 11. NEXT STEPS (BEFORE REAL-MONEY PAYMENTS)

1. **Engage legal counsel** to determine which payment gateway licences are required in each jurisdiction served.
2. **Obtain payment gateway licences** and execute contracts with licensed payment providers.
3. **Obtain PCI-DSS compliance** (if processing card payments).
4. **Configure `CRYPTO_WEBHOOK_SECRET` and `FIAT_WEBHOOK_SECRET`** with provider-issued values.
5. **Set `WITHDRAW_REVIEW_THRESHOLD`** appropriate to your risk appetite.
6. **Integrate KYC/AML provider** for customer identification on real-money accounts.
7. **Establish payment reconciliation and withdrawal review operational procedures.**
8. **Update this document** with actual licence numbers, provider names, and compliance dates.

---

## 12. DISCLAIMER

This document is a template and operational reference only. It does not constitute legal advice. Payment gateway licensing requirements vary significantly by jurisdiction and change frequently. Engage qualified legal counsel and payments compliance specialists before processing any real-money transactions.
