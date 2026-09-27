# MASTER OPENCODE PROMPT: HARDWARE FINGERPRINTING, APP HARDENING & P2P HUBS

> **Scope:** Technical specifications for hardware-level device telemetry, Runtime Application Self-Protection (RASP: root & emulator detection, JS obfuscation), and Localized P2P Fiat Payment Routing Hubs.

---

## 1. HARDWARE-LEVEL DEVICE FINGERPRINTING & ANTI-FRAUD TRACKING

### A. Native Telemetry Collector (`apps/mobile/android`)
Implement a Capacitor plugin (`HardwareFingerprintPlugin.java`) to extract immutable hardware identifiers:

```java
// Hardware Component Signals
1. MediaDrm Device Unique ID: Widevine UUID (hardware-bound, survives factory reset)
2. Android ID: Settings.Secure.ANDROID_ID
3. System Build Telemetry:
   - Build.BOARD, Build.BRAND, Build.DEVICE, Build.HARDWARE, Build.MANUFACTURER, Build.MODEL
   - CPU Architecture: Build.SUPPORTED_ABIS
4. Display Metric Signature: Screen density, physical dimensions, native refresh rate
5. Sensor Topology: Count and type signature of accelerometer, gyroscope, magnetometer sensors
```

- **Hardware Hash Generation**:
  $$H = \text{SHA256}(\text{MediaDrmID} \parallel \text{AndroidID} \parallel \text{HardwareSerial} \parallel \text{SensorHash})$$
- **Transmission**: The resulting 64-character hash is encrypted via AES-GCM-256 and sent in the `X-Device-Fingerprint` header on every API request.

### B. WebGL & Canvas Telemetry (`apps/web`)
As a secondary fallback for Web browsers, collect hardware rendering signatures:
- WebGL GPU Unmasked Renderer string (`WEBGL_debug_renderer_info`).
- Canvas 2D render hash (drawing a complex shape with text gradient and hashing binary pixels).
- Web Audio API frequency response signature.

### C. Multi-Account Cluster Detection (`services/admin-risk`)
- Maintain Redis Set `fp:users:{hardware_hash}` tracking user IDs linked to the same hardware fingerprint.
- **Alert Trigger**: If `scard(fp:users:{hardware_hash}) > 2`, flag all linked accounts in `risk.fraud_alerts` as a Multi-Account Cluster.
- Automatically restrict withdrawal endpoints (`/wallet/withdraw`) for flagged accounts until compliance review.

---

## 2. APP HARDENING & RASP (ROOT, EMULATOR DETECTION & OBFUSCATION)

### A. Root & System Integrity Detection (`apps/mobile`)
Native RASP checks executed before app bundle initialization:

1. **Root Binary Checks**: Scan common paths (`/system/app/Superuser.apk`, `/system/xbin/su`, `/sbin/su`, `/system/sd/xbin/su`).
2. **Build Tag Inspection**: Verify `Build.TAGS` does not contain `test-keys` (custom/untrusted ROM indicator).
3. **BusyBox & Magisk Detect**: Check for active Magisk mounts (`/proc/self/mounts` scanning for `magisk` or `core/mirror`).
4. **Action on Root Detect**: App displays a security alert and terminates immediately (`System.exit(0)`).

### B. Emulator & Virtualization Detection (`apps/mobile`)
Verify execution environment is a physical device:

1. **Hardware String Checks**:
   - Reject if `Build.FINGERPRINT` starts with `generic`, `unknown`, or contains `vbox`.
   - Reject if `Build.HARDWARE` contains `goldfish`, `ranchu`, or `vbox86`.
2. **QEMU Pipe Files**: Check existence of `/dev/socket/qemud` or `/dev/qemu_pipe`.
3. **Sensor Activity Verification**: Real devices present tiny ambient accelerometer jitter; static zero-variance readings signal an emulator.

### C. JavaScript & SPA Asset Obfuscation Pipeline (`apps/web`)
Configure Vite build pipeline (`vite.config.ts`) with advanced JS obfuscation:

```typescript
import { rollupObfuscator } from "rollup-plugin-obfuscator";

export default defineConfig({
  build: {
    minify: "terser",
    terserOptions: {
      compress: { drop_console: true, drop_debugger: true },
      mangle: { toplevel: true }
    },
    rollupOptions: {
      plugins: [
        rollupObfuscator({
          compact: true,
          controlFlowFlattening: true,
          controlFlowFlatteningThreshold: 0.75,
          deadCodeInjection: true,
          deadCodeInjectionThreshold: 0.4,
          stringArray: true,
          stringArrayEncoding: ["base64", "rc4"],
          stringArrayThreshold: 0.8,
          transformObjectKeys: true,
          unicodeEscapeSequence: false
        })
      ]
    }
  }
});
```

---

## 3. LOCALIZED P2P FIAT PAYMENT ROUTING HUBS

To process local currency transactions without traditional app store billing infrastructure, implement a distributed **P2P Liquidity Hub Protocol**.

### A. Hub Architecture & Stake Collateral (`services/payment-p2p`)

```
[ User Cash-in / Cash-out Request ]
                │
                ▼
   ┌──────────────────────────┐
   │ payment-p2p Matchmaker   │
   └──────────────────────────┘
                │
     ┌──────────┴──────────┐
     ▼                     ▼
┌───────────┐        ┌───────────┐
│ Hub Alpha │        │  Hub Beta │  (Staked Liquidity Merchants)
│  (UPI)    │        │  (Bank)   │
└───────────┘        └───────────┘
```

1. **Merchant Hub Roles**: Trusted regional agents stake a coin collateral deposit into `services/wallet` (`ACCOUNT_TYPE = HUB_COLLATERAL`).
2. **Order Capacity**: A Hub can only accept active P2P trade volumes up to $80\%$ of their staked collateral.

### B. Intelligent Payment Routing Algorithm (`services/payment-p2p`)
When a player initiates a deposit or withdrawal, the routing engine scores available Hubs:

$$\text{HubScore} = (w_1 \times \text{Uptime}) + (w_2 \times \text{SuccessRate}) + (w_3 \times \text{AvailableLiquidity}) - (w_4 \times \text{AvgFulfillmentTimeMs})$$

- **Routing Criteria**:
  - Filter Hubs matching the user's localized payment method (UPI, IMPS, QR Pay, Regional Bank Transfer).
  - Assign request to the highest-scoring Hub with active capacity.

### C. Transaction Lifecycle & Proof Verification

1. **Deposit (User buying coins)**:
   - User requests 1,000 Coins.
   - Router locks 1,000 Coins from Hub's collateral into `ESCROW_LOCK`.
   - App displays Hub's payment QR / UPI ID with a unique 6-digit transaction reference tag.
   - User pays via bank app, submits reference ID + receipt screenshot.
   - Hub confirms receipt in app (or automated SMS payload hook verifies bank SMS notification).
   - `services/wallet` transfers 1,000 Coins from `ESCROW_LOCK` to User `USER_MAIN`.

2. **Withdrawal (User selling coins)**:
   - User requests cashout of 1,000 Coins.
   - `services/wallet` locks User's 1,000 Coins into `ESCROW_LOCK`.
   - Router assigns order to Hub with fiat payout capacity.
   - Hub transfers fiat to User's bank account and submits reference tag.
   - User confirms receipt -> Coins transferred from `ESCROW_LOCK` to Hub's collateral account.

### D. P2P Hub Schemas (`DATABASE.md`)

```sql
-- Payment Hub Operators
CREATE TABLE payment.p2p_hubs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    operator_user_id UUID NOT NULL REFERENCES wallet.ledger_accounts(id),
    hub_name VARCHAR(50) NOT NULL,
    supported_methods JSONB NOT NULL, -- ["UPI", "IMPS", "BANK_TRANSFER"]
    collateral_balance NUMERIC(20, 8) NOT NULL DEFAULT 0.00000000,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    success_rate NUMERIC(5, 2) DEFAULT 100.00,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Hub Order Allocation Logs
CREATE TABLE payment.p2p_hub_allocations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES payment.p2p_orders(id),
    hub_id UUID NOT NULL REFERENCES payment.p2p_hubs(id),
    score_at_allocation NUMERIC(10, 4) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'ALLOCATED',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

---

## 4. DEFINITION OF DONE FOR HARDENING & P2P HUBS

1. **Fingerprinting**: `HardwareFingerprintPlugin` extracts Widevine UUID and build signatures on Android, providing consistent 64-char hashes that survive app reinstalls.
2. **RASP Checks**: App refuses launch on rooted devices / emulators and logs telemetry alert to `services/admin-risk`.
3. **JS Obfuscation**: Production Vite build converts web assets into control-flow flattened, string-array encoded JavaScript.
4. **P2P Hub Routing**: Intelligent routing engine matches deposits/withdrawals to staked liquidity hubs within 500ms while maintaining zero ledger variance.
