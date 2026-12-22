/**
 * The server's API errors (#4). Every error either port returns is an `openapi.yaml` `Error`
 * body, `{ code, message }`, with the HTTP status the contract gives that code.
 *
 * Endpoints never build error responses by hand: they throw an `ApiError`, or `unwrap()` a
 * shared-rule result, and the error handler in `error-handler.ts` (installed on both ports by
 * `createApp` in `server.ts`) turns it into the response.
 */
import type { RuleResult } from './shared/rules.js';

/** Exactly the `ErrorCode` enum in `openapi.yaml`, in the same order. `errors.test.ts` checks it. */
export const ERROR_CODES = [
  'not_found',
  'room_full',
  'wrong_password',
  'server_unavailable',
  'not_in_room',
  'invalid_input',
  'file_too_large',
  'room_storage_full',
  'total_storage_full',
  'unauthorized',
  'forbidden',
  'rate_limited',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** The HTTP status of each code, as the operations' responses in `openapi.yaml` give it. */
export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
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
};

/**
 * The message when none is given. The first nine use the same words as `DEFAULT_MESSAGES`
 * in `frontend/src/services/errors.ts`, so people see the same text from the mock and the
 * server.
 */
export const DEFAULT_ERROR_MESSAGES: Readonly<Record<ErrorCode, string>> = {
  not_found: 'This room does not exist or its link has expired.',
  room_full: 'This room is full.',
  wrong_password: "That password doesn't match.",
  server_unavailable: "The host's server is not reachable right now.",
  not_in_room: 'You are no longer in this room.',
  invalid_input: 'Some of the details are not valid.',
  file_too_large: 'This file is larger than the allowed size.',
  room_storage_full: "This room's storage is full.",
  total_storage_full: "The host's storage is full.",
  unauthorized: 'Please sign in to the dashboard again.',
  forbidden: 'The dashboard can only be opened on this PC.',
  rate_limited: 'Too many attempts. Try again in a moment.',
};

/** The codes that never carry `Retry-After`. */
export type PlainErrorCode = Exclude<ErrorCode, 'rate_limited' | 'server_unavailable'>;

export interface RetryOptions {
  message?: string;
  /** Seconds until the client may try again. Sent as a whole number, rounded up, at least 1. */
  retryAfterSeconds: number;
}

/** An error an endpoint throws on purpose. `message` is safe to show to people. */
export class ApiError extends Error {
  readonly code: ErrorCode;
  /** Only ever set for `rate_limited` (always) and `server_unavailable` (when given). */
  readonly retryAfterSeconds: number | undefined;

  /** `rate_limited` always says when to try again. */
  constructor(code: 'rate_limited', options: RetryOptions);
  /** `server_unavailable` may say when to try again. */
  constructor(code: 'server_unavailable', messageOrOptions?: string | Partial<RetryOptions>);
  constructor(code: PlainErrorCode, message?: string);
  constructor(code: ErrorCode, messageOrOptions?: string | Partial<RetryOptions>) {
    const options = typeof messageOrOptions === 'string' ? { message: messageOrOptions } : (messageOrOptions ?? {});
    super(options.message ?? DEFAULT_ERROR_MESSAGES[code]);
    this.name = 'ApiError';
    this.code = code;
    const mayRetry = code === 'rate_limited' || code === 'server_unavailable';
    this.retryAfterSeconds = mayRetry ? options.retryAfterSeconds : undefined;
  }

  get status(): number {
    return ERROR_STATUS[this.code];
  }
}

/** The `Retry-After` header value: whole seconds, rounded up, at least 1. */
export function retryAfterHeader(seconds: number): string {
  return String(Number.isFinite(seconds) ? Math.max(1, Math.ceil(seconds)) : 1);
}

/**
 * The value of a shared-rule check, or an `ApiError` with the violation's code and message
 * unchanged: `const name = unwrap(checkDisplayName(body.displayName))`.
 */
export function unwrap<T>(result: RuleResult<T>): T {
  if (result.ok) return result.value;
  throw new ApiError(result.error.code, result.error.message);
}

/** The body of a 404 for a path without a route. Not the room message, which is about rooms. */
export const NO_ROUTE_MESSAGE = 'There is nothing at this address.';

/** The body of a 500. Never includes the original error's text. */
export const UNEXPECTED_ERROR_MESSAGE = "Something went wrong on the host's server. Try again.";
