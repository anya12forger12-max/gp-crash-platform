import { randomBytes } from "node:crypto";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function encode(val: bigint, alphabet: string, padChars: number): string {
  const len = BigInt(alphabet.length);
  let out = "";
  let v = val;
  do {
    out = alphabet[Number(v % len)] + out;
    v = v / len;
  } while (v > 0n);
  return out.padStart(padChars, alphabet[0]);
}

/** Sortable, 26-char Crockford-base32 ULID (48-bit timestamp + 80 bits entropy). */
export function ulid(): string {
  const ts = BigInt(Date.now());
  const bytes = randomBytes(10);
  let entropy = 0n;
  for (const b of bytes) entropy = (entropy << 8n) | BigInt(b);
  return encode(ts, CROCKFORD, 10) + encode(entropy, CROCKFORD, 16);
}

export const monoidUlid = ulid;
