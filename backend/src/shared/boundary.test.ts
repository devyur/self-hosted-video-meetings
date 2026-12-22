import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The files in this folder also run in the browser (the frontend's mock imports them), so
// they may only import each other and must not use Node-only APIs.
const DIR = dirname(fileURLToPath(import.meta.url));
const IMPORT = /\b(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g;
const NODE_ONLY = /node:|\bprocess\.|\bBuffer\b|\brequire\(/;

const sources = readdirSync(DIR).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));

function imports(text: string): string[] {
  return [...text.matchAll(IMPORT)].map((m) => m[1] ?? m[2]);
}

describe('shared folder boundary', () => {
  it('has source files to check', () => {
    expect(sources).toContain('rules.ts');
  });

  it.each(sources)('%s imports only files in this folder', (name) => {
    const outside = imports(readFileSync(join(DIR, name), 'utf8')).filter((spec) => !spec.startsWith('./'));
    expect(outside).toEqual([]);
  });

  it.each(sources)('%s uses no Node-only APIs', (name) => {
    const lines = readFileSync(join(DIR, name), 'utf8')
      .split('\n')
      .filter((line) => NODE_ONLY.test(line));
    expect(lines).toEqual([]);
  });

  it('catches the things it looks for', () => {
    expect(imports("import { x } from 'fastify';\nimport y from \"../config.js\";\nimport './z.js';")).toEqual([
      'fastify',
      '../config.js',
      './z.js',
    ]);
    expect(imports("export { a } from './a.js';\nconst m = await import('node:fs');")).toEqual(['./a.js', 'node:fs']);
    for (const bad of ["import fs from 'node:fs'", 'process.env.X', 'Buffer.from(x)', "require('fs')"]) {
      expect(NODE_ONLY.test(bad)).toBe(true);
    }
  });
});
