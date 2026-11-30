/**
 * Offline fairness adapter for the performance evidence scripts.
 *
 * Preference order:
 *   1. the real `packages/shared-types/src/fairness.ts` source (Node >= 22.18
 *      type stripping, with a resolver shim for its `.js` -> `.ts` imports);
 *   2. a compiled `packages/shared-types/dist/fairness.js` if one appears;
 *   3. an exact local BigInt reimplementation, with a loud caveat.
 *
 * No network, no wallet, no database, no services.
 */
import { createHash, createHmac } from 'node:crypto';

const SOURCE_TS = new URL('../../packages/shared-types/src/fairness.ts', import.meta.url);
const SOURCE_JS = new URL('../../packages/shared-types/dist/fairness.js', import.meta.url);
const CAP_CENTS = 1_000_000n; // CRASH_MAX 10000.00 * 100

export const LOCAL_CAVEAT =
  'Local BigInt reimplementation of packages/shared-types/src/fairness.ts: ' +
  'HMAC-SHA256(serverSeed, clientSeed:nonce), first 52 bits, ' +
  'floor(100 * (1 - houseEdge) / (1 - x)) / 100, clamped to [1.00, 10000.00]. ' +
  'Verified against fixed vectors when the TypeScript source is importable; ' +
  'it is evidence-only and is not the production fairness module.';

let hookInstalled = false;
let sourcePromise;

/** Resolve the TS source's `./money.js` specifier to `./money.ts` for Node type stripping. */
async function installTypeScriptResolver() {
  if (hookInstalled) return;
  const moduleApi = await import('node:module');
  if (typeof moduleApi.registerHooks !== 'function') return; // Node 20: fall back
  moduleApi.registerHooks({
    resolve(specifier, context, next) {
      if (
        specifier === './money.js' &&
        typeof context.parentURL === 'string' &&
        context.parentURL.endsWith('/fairness.ts')
      ) {
        return next(new URL('./money.ts', context.parentURL).href, context);
      }
      return next(specifier, context);
    },
  });
  hookInstalled = true;
}

async function loadSource() {
  if (sourcePromise) return sourcePromise;
  sourcePromise = (async () => {
    await installTypeScriptResolver();
    for (const [url, label] of [
      [SOURCE_TS, 'packages/shared-types/src/fairness.ts'],
      [SOURCE_JS, 'packages/shared-types/dist/fairness.js'],
    ]) {
      try {
        const loaded = await import(url.href);
        if (typeof loaded.computeCrashPoint === 'function') return { loaded, label };
      } catch {
        // Importability varies by Node version; the local reimplementation is below.
      }
    }
    return null;
  })();
  return sourcePromise;
}

/** Parse a non-negative decimal string as an exact fraction (max 8 fractional digits). */
function decimalFraction(raw) {
  const text = String(raw);
  const match = /^(\d+)(?:\.(\d{1,8}))?$/.exec(text);
  if (!match) throw new Error(`Expected a non-negative decimal string, got ${JSON.stringify(raw)}`);
  const fraction = match[2] ?? '';
  const denominator = 10n ** BigInt(fraction.length || 1);
  const numerator = BigInt(match[1]) * denominator + BigInt(fraction.padEnd(fraction.length || 1, '0'));
  return { numerator, denominator };
}

export function sha256HexLocal(input) {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * Crash point in integer cents, computed locally without TypeScript or Decimal.
 * This is a reimplementation, not the production module; use `resolveFairness()`
 * so the real source is used whenever it is importable.
 */
export function computeCrashCentsLocal(serverSeed, clientSeed, nonce, houseEdge = '0.01') {
  const edge = decimalFraction(houseEdge);
  if (edge.numerator >= edge.denominator) {
    throw new Error(`houseEdge must be >= 0 and < 1, got ${houseEdge}`);
  }
  if (!Number.isSafeInteger(nonce) || nonce < 0) {
    throw new Error(`nonce must be a non-negative integer, got ${JSON.stringify(nonce)}`);
  }

  const digest = createHmac('sha256', serverSeed).update(`${clientSeed}:${nonce}`).digest('hex');
  let bits = 0n;
  for (let i = 0; i < 7; i += 1) {
    bits = (bits << 8n) | BigInt(Number.parseInt(digest.slice(i * 2, i * 2 + 2), 16));
  }
  bits >>= 4n; // first 52 bits: source reads 7 bytes then divides by 16 and floors
  if (bits === 0n) return 100n;

  const boundary = 1n << 52n;
  const complement = edge.denominator - edge.numerator;
  let cents = (complement * boundary * 100n) / (edge.denominator * (boundary - bits));
  if (cents < 100n) cents = 100n;
  if (cents > CAP_CENTS) cents = CAP_CENTS;
  return cents;
}

export function crashCentsToDisplay(cents) {
  return (Number(cents) / 100).toFixed(2);
}

/** Convert the source's two-decimal Decimal output to integer cents without float money math. */
function decimalToCents(value) {
  const text = value.toString();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) throw new Error(`Unexpected crash point from fairness source: ${text}`);
  const fraction = (match[2] ?? '').padEnd(2, '0').slice(0, 2);
  return BigInt(match[1]) * 100n + BigInt(fraction);
}

const VECTORS = [
  ['demo-server-seed-001', 'demo-client-seed', 1],
  ['vector-server-alpha', 'client-alpha', 7],
  ['vector-server-beta', 'client-beta', 42],
  ['vector-server-gamma', 'client-gamma', 1234],
];

export function crossCheckLocalAgainstSource(fairness, houseEdge = '0.01') {
  if (!fairness.usesSource) return null;
  const mismatches = [];
  for (const [serverSeed, clientSeed, nonce] of VECTORS) {
    const local = computeCrashCentsLocal(serverSeed, clientSeed, nonce, houseEdge);
    const source = decimalToCents(
      fairness.loaded.computeCrashPoint(serverSeed, clientSeed, nonce, String(houseEdge))
    );
    if (local !== source) {
      mismatches.push({
        serverSeed,
        clientSeed,
        nonce,
        local: crashCentsToDisplay(local),
        source: crashCentsToDisplay(source),
      });
    }
  }
  return { vectors: VECTORS.length, mismatches, matched: mismatches.length === 0 };
}

/**
 * @param {'auto'|'source'|'local'} mode
 * @returns {Promise<{formulaSource: string, usesSource: boolean, loaded: object|null,
 *   houseEdgeDefault: string, capCents: bigint, sha256Hex: function,
 *   computeCrashCents: function}>}
 */
export async function resolveFairness(mode = 'auto') {
  if (!['auto', 'source', 'local'].includes(mode)) {
    throw new Error(`Invalid fairness mode ${JSON.stringify(mode)}: use auto, source or local`);
  }
  const found = mode === 'local' ? null : await loadSource();
  if (!found) {
    if (mode === 'source') {
      throw new Error(
        'FAIRNESS_MODE=source requested but the shared-types fairness source is not importable ' +
          'on this Node version; use auto or local.'
      );
    }
    return {
      formulaSource: `local reimplementation — ${LOCAL_CAVEAT}`,
      usesSource: false,
      loaded: null,
      houseEdgeDefault: '0.01',
      capCents: CAP_CENTS,
      sha256Hex: sha256HexLocal,
      computeCrashCents: computeCrashCentsLocal,
    };
  }

  const { loaded, label } = found;
  return {
    formulaSource: label,
    usesSource: true,
    loaded,
    houseEdgeDefault: String(loaded.HOUSE_EDGE_DEFAULT ?? 0.01),
    capCents: capCentsFromSource(loaded.CRASH_MAX),
    sha256Hex: typeof loaded.sha256Hex === 'function' ? loaded.sha256Hex : sha256HexLocal,
    computeCrashCents: (serverSeed, clientSeed, nonce, houseEdge) =>
      decimalToCents(loaded.computeCrashPoint(serverSeed, clientSeed, nonce, String(houseEdge))),
  };
}

function capCentsFromSource(cap) {
  const value = Number(cap ?? 10000);
  if (!Number.isFinite(value) || value <= 0) return CAP_CENTS;
  return BigInt(Math.floor(value * 100));
}
