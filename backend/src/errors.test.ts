import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ApiError,
  DEFAULT_ERROR_MESSAGES,
  ERROR_CODES,
  ERROR_STATUS,
  retryAfterHeader,
  unwrap,
  type ErrorCode,
} from './errors.js';
import { checkDisplayName, type RuleErrorCode } from './shared/rules.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The values of `components.schemas.ErrorCode.enum` in openapi.yaml, read as text. */
function openApiErrorCodes(): string[] {
  const yaml = readFileSync(path.join(repoRoot, 'openapi.yaml'), 'utf8');
  const block = /\n {4}ErrorCode:\n(?: {6}.*\n|\s*\n)*? {6}enum:\n((?: {8}- .*\n)+)/.exec(yaml);
  if (!block) throw new Error('ErrorCode enum not found in openapi.yaml');
  return block[1].split('\n').filter(Boolean).map((line) => line.replace(/^ {8}- /, '').trim());
}

/** `DEFAULT_MESSAGES` in the frontend's services errors, read as text. */
function frontendDefaultMessages(): Record<string, string> {
  const source = readFileSync(path.join(repoRoot, 'frontend', 'src', 'services', 'errors.ts'), 'utf8');
  const block = /DEFAULT_MESSAGES[^{]*\{([^}]*)\}/.exec(source);
  if (!block) throw new Error('DEFAULT_MESSAGES not found in frontend/src/services/errors.ts');
  const entries = [...block[1].matchAll(/^\s*(\w+): (['"])(.*)\2,?\s*$/gm)].map((m) => [m[1], m[3]]);
  return Object.fromEntries(entries);
}

// Compile-time checks (run by `npm run typecheck`): every rule code has a server code, and so
// a status. Adding a rule code that isn't an ErrorCode fails here.
const ruleCodeIsErrorCode: ErrorCode = null as unknown as RuleErrorCode;
void ruleCodeIsErrorCode;

describe('error codes', () => {
  it('are exactly the ErrorCode enum in openapi.yaml', () => {
    const fromContract = openApiErrorCodes();
    expect(fromContract).toHaveLength(12);
    expect([...ERROR_CODES]).toEqual(fromContract);
  });

  it('each have one status, as the contract gives it', () => {
    expect(ERROR_STATUS).toEqual({
      invalid_input: 400,
      not_in_room: 401,
      unauthorized: 401,
      wrong_password: 403,
      forbidden: 403,
      not_found: 404,
      room_full: 409,
      file_too_large: 413,
      room_storage_full: 507,
      total_storage_full: 507,
      rate_limited: 429,
      server_unavailable: 503,
    });
    for (const code of ERROR_CODES) {
      expect(new ApiError(code as 'not_found').status, code).toBe(ERROR_STATUS[code]);
    }
  });
});

describe('ApiError', () => {
  it('uses the frontend default messages for the nine codes the frontend knows', () => {
    const frontend = frontendDefaultMessages();
    expect(Object.keys(frontend)).toHaveLength(9);
    for (const [code, message] of Object.entries(frontend)) {
      expect(DEFAULT_ERROR_MESSAGES[code as ErrorCode], code).toBe(message);
    }
    expect(new ApiError('not_found').message).toBe('This room does not exist or its link has expired.');
  });

  it('has plain defaults for the three host-side codes', () => {
    expect(new ApiError('unauthorized').message).toBe('Please sign in to the dashboard again.');
    expect(new ApiError('forbidden').message).toBe('The dashboard can only be opened on this PC.');
    expect(new ApiError('rate_limited', { retryAfterSeconds: 1 }).message).toBe(
      'Too many attempts. Try again in a moment.',
    );
  });

  it('takes an optional message', () => {
    const error = new ApiError('invalid_input', 'Give the room a name.');
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ code: 'invalid_input', message: 'Give the room a name.', status: 400 });
    expect(error.retryAfterSeconds).toBeUndefined();
  });

  it('keeps retryAfterSeconds for rate_limited and server_unavailable only', () => {
    expect(new ApiError('rate_limited', { retryAfterSeconds: 2.3 }).retryAfterSeconds).toBe(2.3);
    expect(new ApiError('rate_limited', { message: 'Wait.', retryAfterSeconds: 5 })).toMatchObject({
      message: 'Wait.',
      retryAfterSeconds: 5,
    });
    expect(new ApiError('server_unavailable', { retryAfterSeconds: 10 }).retryAfterSeconds).toBe(10);
    expect(new ApiError('server_unavailable').retryAfterSeconds).toBeUndefined();
    expect(new ApiError('server_unavailable', 'Restarting.').message).toBe('Restarting.');
  });

  it('requires retryAfterSeconds for rate_limited, and refuses it for other codes, at compile time', () => {
    // @ts-expect-error rate_limited must say when to try again
    expect(() => new ApiError('rate_limited')).not.toThrow();
    // @ts-expect-error a plain message isn't enough for rate_limited
    expect(() => new ApiError('rate_limited', 'Slow down.')).not.toThrow();
    // @ts-expect-error not_found never sends Retry-After
    const notFound = new ApiError('not_found', { retryAfterSeconds: 3 });
    expect(notFound.retryAfterSeconds).toBeUndefined();
  });
});

describe('retryAfterHeader', () => {
  it('is whole seconds, rounded up, at least 1', () => {
    expect(retryAfterHeader(0.2)).toBe('1');
    expect(retryAfterHeader(2.3)).toBe('3');
    expect(retryAfterHeader(60)).toBe('60');
    expect(retryAfterHeader(0)).toBe('1');
    expect(retryAfterHeader(-5)).toBe('1');
    expect(retryAfterHeader(Number.NaN)).toBe('1');
  });
});

describe('unwrap', () => {
  it('returns the value of an accepted rule result', () => {
    expect(unwrap(checkDisplayName('  Ana '))).toBe('Ana');
  });

  it('throws an ApiError with the violation code and message unchanged', () => {
    expect(() => unwrap(checkDisplayName(''))).toThrow(ApiError);
    try {
      unwrap(checkDisplayName(''));
    } catch (error) {
      expect(error).toMatchObject({ code: 'invalid_input', message: 'Enter a name so others know who you are.' });
    }
  });
});
