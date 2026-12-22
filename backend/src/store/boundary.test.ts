import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Only this folder talks to the database (#5): `node:sqlite` is not yet marked stable, so
// any change to it should touch one folder. Tests outside it don't import it either.
const STORE = dirname(fileURLToPath(import.meta.url));
const SRC = dirname(STORE);
const SQLITE = /['"](?:node:)?sqlite['"]|better-sqlite3/;

const outside = (readdirSync(SRC, { recursive: true }) as string[])
  .map((name) => name.split(sep).join('/'))
  .filter((name) => /\.(?:ts|mts|cts|js|mjs|cjs)$/.test(name) && !name.startsWith('store/'))
  .sort();

describe('store boundary', () => {
  it('has files outside store/ to check', () => {
    expect(outside).toContain('server.ts');
  });

  it('no file outside src/store/ imports node:sqlite', () => {
    const offenders = outside.filter((name) => SQLITE.test(readFileSync(join(SRC, name), 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('catches the imports it looks for', () => {
    expect(SQLITE.test("import { DatabaseSync } from 'node:sqlite';")).toBe(true);
    expect(SQLITE.test('await import("node:sqlite")')).toBe(true);
    expect(SQLITE.test("import Database from 'better-sqlite3';")).toBe(true);
    expect(SQLITE.test("import { openStore } from './store/index.js';")).toBe(false);
  });
});
