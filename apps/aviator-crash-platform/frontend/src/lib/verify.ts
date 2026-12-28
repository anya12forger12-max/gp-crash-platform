/* ========================================================================
   Browser fairness verifier (Frontend Design Specification §11).

   Mirrors the server's provably-fair formula with Web Crypto + BigInt so a
   player can independently check a revealed round:

     digest = HMAC_SHA256(serverSeed, `${clientSeed}:${nonce}`)
     h      = first 52 bits of digest
     x      = h / 2^52
     crash  = min(cap, floor(100 * (1 - houseEdge) / (1 - x)) / 100)

   This never places a bet or moves money.
   ======================================================================== */

export interface VerifyResult {
  seedHash: string;
  commitmentMatches: boolean | null;
  crashPoint: string;
}

const encoder = new TextEncoder();
const SCALE_DIGITS = 8;
const SCALE = 10n ** BigInt(SCALE_DIGITS);

async function hmacSha256Hex(key: string, message: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** First 52 bits of the digest, as a BigInt. */
function first52Bits(hex: string): bigint {
  let value = 0n;
  for (let i = 0; i < 7; i++) {
    value = (value << 8n) | BigInt(parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  }
  return value >> 4n; // 56 bits -> 52 bits
}

/** Parse a non-negative decimal string/number into fixed 8-decimal BigInt. */
function parseScaled(value: string | number): bigint | null {
  const text = String(value).trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  const padded = (frac + "0".repeat(SCALE_DIGITS)).slice(0, SCALE_DIGITS);
  return BigInt(whole) * SCALE + BigInt(padded || "0");
}

/**
 * Compute the crash point in the browser. `houseEdge` and `crashMax` come
 * from the server snapshot so the verifier follows the deployment config.
 */
export async function computeCrashPointBrowser(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  houseEdge = "0.01",
  publishedHash?: string,
  crashMax = 10000,
): Promise<VerifyResult> {
  const digest = await hmacSha256Hex(serverSeed, `${clientSeed}:${nonce}`);
  const h = first52Bits(digest);
  const boundary = 2n ** 52n;

  const edgeScaled = parseScaled(houseEdge);
  if (edgeScaled === null || edgeScaled < 0n || edgeScaled >= SCALE) {
    throw new Error("Invalid house edge");
  }

  let crashScaled: bigint; // crash * 100
  if (h === 0n) {
    crashScaled = 100n;
  } else {
    // crash = edge * 2^52 / (2^52 - h), floored to 2 decimals:
    // crash*100 = floor(edge * 2^52 * 100 / (2^52 - h))
    const edge = SCALE - edgeScaled;
    crashScaled = (edge * boundary * 100n) / (SCALE * (boundary - h));
  }
  if (crashScaled < 100n) crashScaled = 100n;

  const capNumber = Number(crashMax);
  const capScaled = Number.isFinite(capNumber) && capNumber > 0 ? parseScaled(crashMax) : null;
  let crashPoint: string;
  if (capScaled !== null && crashScaled * 1_000_000n > capScaled) {
    crashPoint = capNumber.toFixed(2);
  } else {
    crashPoint = (Number(crashScaled) / 100).toFixed(2);
  }

  const seedHash = await sha256Hex(serverSeed);
  const commitmentMatches = publishedHash ? seedHash === publishedHash : null;

  return { seedHash, commitmentMatches, crashPoint };
}
