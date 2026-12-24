/**
 * Room passwords (#5): stored only as salted scrypt hashes, never in plain text.
 *
 * The stored string carries its own parameters, `scrypt$<N>$<r>$<p>$<salt>$<hash>` (salt and
 * hash in base64), so the cost can be raised later without breaking rooms stored earlier.
 * Passwords are not trimmed, but are Unicode-normalised (NFC) first, so `é` typed as one
 * character on a PC and as `e` + combining accent on a phone give the same hash.
 *
 * `node:crypto` only. The async `scrypt` runs on libuv's thread pool, so checking a password
 * doesn't block the server while it takes its ~100 ms.
 */
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/** CPU/memory cost (2^15), block size and parallelism for new hashes. */
export const SCRYPT_N = 2 ** 15;
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;
export const SALT_BYTES = 16;
export const KEY_BYTES = 32;
/** scrypt needs 128 * N * r bytes (32 MiB here), and Node's default limit is exactly 32 MiB, which refuses it. */
const MIN_MAXMEM = 64 * 1024 * 1024;
/**
 * Upper bounds for parameters read from a stored string, just above what `hashPassword`
 * writes, so a damaged or tampered row can't make a join's password check run for minutes
 * or take gigabytes of memory (#6; at N = 2^20, r = 32, p = 16 one check took over 6 minutes
 * and about 4 GB). A string over any cap is `false` without deriving a key.
 *
 * Raise these together with `SCRYPT_N`, `SCRYPT_R` and `SCRYPT_P`, or every room stored with
 * the new parameters stops accepting its password. `passwords.test.ts` checks they are at
 * least the current parameters.
 */
export const MAX_N = 2 ** 16;
export const MAX_R = 8;
export const MAX_P = 2;

const PREFIX = 'scrypt';
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function derive(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  const options: ScryptOptions = { N: n, r, p, maxmem: Math.max(MIN_MAXMEM, 2 * 128 * n * r) };
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFC'), salt, KEY_BYTES, options, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

/** Hashes a room password with a new random salt. An empty password is a mistake by the caller: no password is `null`. */
export async function hashPassword(password: string): Promise<string> {
  if (password === '') throw new Error('An empty password is not hashed; store null for no password.');
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  return [PREFIX, SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('base64'), key.toString('base64')].join('$');
}

interface ParsedHash {
  n: number;
  r: number;
  p: number;
  salt: Buffer;
  key: Buffer;
}

function parse(stored: string): ParsedHash | undefined {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== PREFIX) return undefined;
  const [n, r, p] = parts.slice(1, 4).map((part) => (/^[0-9]{1,8}$/.test(part) ? Number(part) : NaN));
  const powerOfTwo = n > 1 && (n & (n - 1)) === 0;
  if (!powerOfTwo || n > MAX_N || !(r >= 1 && r <= MAX_R) || !(p >= 1 && p <= MAX_P)) return undefined;
  if (!BASE64.test(parts[4]) || !BASE64.test(parts[5])) return undefined;
  return { n, r, p, salt: Buffer.from(parts[4], 'base64'), key: Buffer.from(parts[5], 'base64') };
}

/**
 * Whether `password` matches a string from `hashPassword`. Never throws: an empty password,
 * a wrong one, a malformed stored string and a stored hash that isn't `KEY_BYTES` long are
 * all `false`.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (typeof password !== 'string' || password === '' || typeof stored !== 'string') return false;
  const parsed = parse(stored);
  if (!parsed || parsed.key.length !== KEY_BYTES || parsed.salt.length === 0) return false;
  try {
    const key = await derive(password, parsed.salt, parsed.n, parsed.r, parsed.p);
    return timingSafeEqual(key, parsed.key);
  } catch {
    return false;
  }
}
