import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The files in this folder also run in the browser (the frontend's mock imports them), so
// they may only import each other and must not use Node-only APIs. They are pure: time is
// passed in (`now`), never read from the clock.
const DIR = dirname(fileURLToPath(import.meta.url));
const IMPORT = /\b(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g;
const NODE_ONLY = /node:|\bprocess\.|\bBuffer\b|\brequire\(/;
// Date.now, performance.now, and new Date() / new Date without arguments. new Date(ms) is fine.
const CLOCK = /\bDate\s*\.\s*now\b|\bperformance\s*\.\s*now\b|\bnew\s+Date\s*\(\s*\)|\bnew\s+Date\b(?!\s*\()/;

/** Any script or TypeScript file, whatever its extension; test files are `*.test.*`. */
const SOURCE = /\.(?:ts|mts|cts|tsx|js|mjs|cjs|jsx)$/;
const TEST = /\.test\.[^.]+$/;

const sources = (readdirSync(DIR, { recursive: true }) as string[])
  .map((name) => name.split(sep).join('/'))
  .filter((name) => SOURCE.test(name) && !TEST.test(name))
  .sort();

function imports(text: string): string[] {
  return [...text.matchAll(IMPORT)].map((m) => m[1] ?? m[2]);
}

/** Imports that leave this folder: packages, `node:` modules, or relative paths that go above it. */
function outsideImports(file: string, text: string): string[] {
  return imports(text).filter((spec) => {
    if (!spec.startsWith('./') && !spec.startsWith('../')) return true;
    const target = relative(DIR, resolve(DIR, dirname(file), spec));
    return target.startsWith('..');
  });
}

/** Relative imports without the `.js` extension that Node needs for the compiled output. */
function importsWithoutJs(text: string): string[] {
  return imports(text).filter((spec) => spec.startsWith('.') && !spec.endsWith('.js'));
}

function matchingLines(text: string, pattern: RegExp): string[] {
  return text.split('\n').filter((line) => pattern.test(line));
}

const read = (name: string) => readFileSync(join(DIR, name), 'utf8');

describe('shared folder boundary', () => {
  it('has source files to check', () => {
    expect(sources).toContain('rules.ts');
    expect(sources.some((name) => TEST.test(name))).toBe(false);
  });

  it.each(sources)('%s imports only files in this folder', (name) => {
    expect(outsideImports(name, read(name))).toEqual([]);
  });

  it.each(sources)('%s ends relative imports in .js', (name) => {
    expect(importsWithoutJs(read(name))).toEqual([]);
  });

  it.each(sources)('%s uses no Node-only APIs', (name) => {
    expect(matchingLines(read(name), NODE_ONLY)).toEqual([]);
  });

  it.each(sources)('%s never reads the clock', (name) => {
    expect(matchingLines(read(name), CLOCK)).toEqual([]);
  });

  it('catches the things it looks for', () => {
    expect(imports("import { x } from 'fastify';\nimport y from \"../config.js\";\nimport './z.js';")).toEqual([
      'fastify',
      '../config.js',
      './z.js',
    ]);
    expect(imports("export { a } from './a.js';\nconst m = await import('node:fs');")).toEqual(['./a.js', 'node:fs']);
    expect(outsideImports('rules.ts', "import a from './a.js';\nimport b from '../errors.js';\nimport c from 'ajv';")).toEqual([
      '../errors.js',
      'ajv',
    ]);
    expect(outsideImports('sub/x.ts', "import a from '../a.js';")).toEqual([]);

    for (const bad of ["import fs from 'node:fs'", 'process.env.X', 'Buffer.from(x)', "require('fs')"]) {
      expect(NODE_ONLY.test(bad), bad).toBe(true);
    }

    expect(importsWithoutJs("import { a } from './rules';\nimport b from './rules.ts';\nimport c from './c.js';")).toEqual([
      './rules',
      './rules.ts',
    ]);

    for (const bad of ['Date.now()', 'const t = Date.now', 'new Date()', 'new Date( )', 'new Date;', 'performance.now()']) {
      expect(CLOCK.test(bad), bad).toBe(true);
    }
    for (const good of ['new Date(ms)', 'new Date(room.emptySince).toISOString()', 'const now = input.now']) {
      expect(CLOCK.test(good), good).toBe(false);
    }

    for (const name of ['rules.ts', 'a.mts', 'a.cts', 'a.tsx', 'a.js', 'a.mjs']) {
      expect(SOURCE.test(name) && !TEST.test(name), name).toBe(true);
    }
    for (const name of ['rules.test.ts', 'a.test.mts', 'a.test.js', 'notes.md', 'data.json']) {
      expect(SOURCE.test(name) && !TEST.test(name), name).toBe(false);
    }
  });
});
