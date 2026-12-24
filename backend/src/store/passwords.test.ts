import { randomBytes, scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  hashPassword,
  KEY_BYTES,
  MAX_N,
  MAX_P,
  MAX_R,
  SALT_BYTES,
  SCRYPT_N,
  SCRYPT_P,
  SCRYPT_R,
  verifyPassword,
} from './passwords.js';

const MIB = 1024 * 1024;

describe('hashPassword', () => {
  it('stores scrypt with N = 2^15, r = 8, p = 1, a 16-byte salt and a 32-byte key in one string', async () => {
    const stored = await hashPassword('correct horse');
    const [name, n, r, p, salt, key, ...rest] = stored.split('$');
    expect({ name, n, r, p, rest }).toEqual({ name: 'scrypt', n: '32768', r: '8', p: '1', rest: [] });
    expect(Buffer.from(salt, 'base64')).toHaveLength(SALT_BYTES);
    expect(Buffer.from(key, 'base64')).toHaveLength(KEY_BYTES);
    expect(stored).not.toContain('correct horse');
  });

  it('gives different strings for the same password (new salt each time), and both verify', async () => {
    const [a, b] = await Promise.all([hashPassword('same'), hashPassword('same')]);
    expect(a).not.toBe(b);
    expect(await verifyPassword('same', a)).toBe(true);
    expect(await verifyPassword('same', b)).toBe(true);
  });

  it('refuses an empty password (no password is null, not "")', async () => {
    await expect(hashPassword('')).rejects.toThrow();
  });
});

describe('verifyPassword', () => {
  it('is true for the right password and false for a wrong or empty one', async () => {
    const stored = await hashPassword('secret');
    expect(await verifyPassword('secret', stored)).toBe(true);
    expect(await verifyPassword('Secret', stored)).toBe(false);
    expect(await verifyPassword('secret2', stored)).toBe(false);
    expect(await verifyPassword('', stored)).toBe(false);
  });

  it('does not trim: " pw" and "pw " are not "pw"', async () => {
    const stored = await hashPassword('pw');
    expect(await verifyPassword(' pw', stored)).toBe(false);
    expect(await verifyPassword('pw ', stored)).toBe(false);
    expect(await verifyPassword(' pw', await hashPassword(' pw'))).toBe(true);
  });

  it('matches é typed as one character and as e + combining accent, both ways', async () => {
    const composed = 'caf\u00e9';
    const decomposed = 'cafe\u0301';
    expect(composed).not.toBe(decomposed);
    expect(await verifyPassword(decomposed, await hashPassword(composed))).toBe(true);
    expect(await verifyPassword(composed, await hashPassword(decomposed))).toBe(true);
  });

  it('is false, without throwing, for malformed stored strings', async () => {
    const good = await hashPassword('pw');
    const parts = good.split('$');
    const malformed = [
      '',
      'pw',
      'scrypt',
      'bcrypt$32768$8$1$' + parts.slice(4).join('$'),
      parts.slice(0, 5).join('$'),
      good + '$extra',
      ['scrypt', '32767', ...parts.slice(2)].join('$'), // N not a power of two
      ['scrypt', '0', ...parts.slice(2)].join('$'),
      ['scrypt', String(2 ** 30), ...parts.slice(2)].join('$'), // far too costly
      ['scrypt', '32768', '0', ...parts.slice(3)].join('$'),
      ['scrypt', '32768', 'x', ...parts.slice(3)].join('$'),
      ['scrypt', '32768', '8', '1', '!!notbase64', parts[5]].join('$'),
      ['scrypt', '32768', '8', '1', parts[4], ''].join('$'),
    ];
    for (const stored of malformed) {
      await expect(verifyPassword('pw', stored), stored).resolves.toBe(false);
    }
  });

  it('is false for a stored hash of a different length', async () => {
    const parts = (await hashPassword('pw')).split('$');
    const short = Buffer.from(parts[5], 'base64').subarray(0, 16).toString('base64');
    const long = Buffer.concat([Buffer.from(parts[5], 'base64'), Buffer.alloc(8)]).toString('base64');
    await expect(verifyPassword('pw', [...parts.slice(0, 5), short].join('$'))).resolves.toBe(false);
    await expect(verifyPassword('pw', [...parts.slice(0, 5), long].join('$'))).resolves.toBe(false);
  });

  it('reads the parameters from the string, so hashes with other costs still verify', async () => {
    // A hash made with N = 2^14, as an older or newer version might store it.
    const { scryptSync, randomBytes } = await import('node:crypto');
    const salt = randomBytes(16);
    const key = scryptSync('pw', salt, 32, { N: 2 ** 14, r: 8, p: 1 });
    const stored = ['scrypt', 2 ** 14, 8, 1, salt.toString('base64'), key.toString('base64')].join('$');
    expect(await verifyPassword('pw', stored)).toBe(true);
    expect(await verifyPassword('wrong', stored)).toBe(false);
  });
});

describe('stored parameters (#6)', () => {
  it('derives the hash with exactly the parameters it writes: scrypt(NFC(pw), salt, 32, N = 2^15, r = 8, p = 1)', async () => {
    const password = 'cafe\u0301 friday';
    const [, n, r, p, salt, key] = (await hashPassword(password)).split('$');
    expect([n, r, p]).toEqual(['32768', '8', '1']);
    const expected = scryptSync(password.normalize('NFC'), Buffer.from(salt, 'base64'), 32, {
      N: 2 ** 15,
      r: 8,
      p: 1,
      maxmem: 64 * MIB,
    });
    expect(key).toBe(expected.toString('base64'));
  });

  it('uses the parameters in the string: an N = 2^14 hash verifies, and not once its N says 2^15', async () => {
    const salt = randomBytes(16);
    const key = scryptSync('pw', salt, 32, { N: 2 ** 14, r: 8, p: 1 });
    const stored = ['scrypt', 2 ** 14, 8, 1, salt.toString('base64'), key.toString('base64')].join('$');
    expect(await verifyPassword('pw', stored)).toBe(true);
    const relabelled = ['scrypt', 2 ** 15, 8, 1, salt.toString('base64'), key.toString('base64')].join('$');
    expect(await verifyPassword('pw', relabelled)).toBe(false);
  });

  it('caps the parameters it reads at N = 2^16, r = 8, p = 2, at least what hashPassword writes', () => {
    expect({ MAX_N, MAX_R, MAX_P }).toEqual({ MAX_N: 2 ** 16, MAX_R: 8, MAX_P: 2 });
    expect(MAX_N).toBeGreaterThanOrEqual(SCRYPT_N);
    expect(MAX_R).toBeGreaterThanOrEqual(SCRYPT_R);
    expect(MAX_P).toBeGreaterThanOrEqual(SCRYPT_P);
  });

  it('accepts a string at the caps', async () => {
    const salt = randomBytes(16);
    const key = scryptSync('pw', salt, 32, { N: MAX_N, r: MAX_R, p: MAX_P, maxmem: 256 * MIB });
    const stored = ['scrypt', MAX_N, MAX_R, MAX_P, salt.toString('base64'), key.toString('base64')].join('$');
    expect(await verifyPassword('pw', stored)).toBe(true);
  }, 20_000);

  it('is false within 100 ms, without deriving a key, for parameters over the caps', async () => {
    const [, , , , salt, key] = (await hashPassword('pw')).split('$');
    const costly: Array<[number, number, number]> = [
      [2 ** 17, 8, 1],
      [2 ** 15, 16, 1],
      [2 ** 15, 8, 4],
      [2 ** 17, 16, 4],
      [2 ** 20, 32, 16], // the old caps
    ];
    for (const [n, r, p] of costly) {
      const stored = ['scrypt', n, r, p, salt, key].join('$');
      const started = performance.now();
      expect(await verifyPassword('pw', stored), stored).toBe(false);
      expect(performance.now() - started, stored).toBeLessThan(100);
    }
  });
});
