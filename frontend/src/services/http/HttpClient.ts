import { ServiceError, type ServiceErrorCode } from '../errors';

/**
 * Every request is aborted after this long and reported as `server_unavailable`. A property
 * of this client, not a meeting rule, so it isn't in `shared/rules.ts`.
 */
export const REQUEST_TIMEOUT_MS = 15_000;

export interface HttpClientOptions {
  /**
   * Prepended to every `/api/...` path. The app leaves it empty: requests go to the page's
   * own origin, through the dev server's `/api` proxy now and the server itself later (#32).
   * Only tests set it, to reach a server directly.
   */
  baseUrl?: string;
  /** Default the global `fetch`; unit tests pass a fake. */
  fetch?: typeof fetch;
}

export interface RequestOptions {
  /** Sent as `Authorization: Bearer <token>`. */
  token?: string;
  /** Sent as JSON with `Content-Type: application/json`. Leave out for no body. */
  body?: unknown;
  /** For the leave on page close (`fetch(..., { keepalive: true })`). */
  keepalive?: boolean;
}

export interface HttpResponse {
  status: number;
  /** The parsed JSON body, or `undefined` when there was none (204). */
  body: unknown;
}

/** The codes the server may send that the UI knows (`ServiceErrorCode`). */
const KNOWN_CODES: ReadonlySet<string> = new Set<ServiceErrorCode>([
  'not_found',
  'room_full',
  'wrong_password',
  'server_unavailable',
  'not_in_room',
  'invalid_input',
  'file_too_large',
  'room_storage_full',
  'total_storage_full',
]);

/**
 * Sends one request to the server and turns every failure into a `ServiceError`:
 *
 * - an `Error` body (`{code, message}`) with a known code becomes that code and message;
 * - anything else is `server_unavailable`: a `fetch` that throws (server stopped, no
 *   network), the 15 s timeout, an error without a readable `Error` body (the dev proxy's
 *   empty 500 or 502), or a code the UI doesn't know yet (`rate_limited`, `unauthorized`,
 *   `forbidden`; #14). An `Error` body's message is kept even then.
 *
 * Successful responses are returned with their parsed body; checking its shape is the
 * caller's job (`expectShape`).
 */
export class HttpClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HttpClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? '';
    // Bound, so the browser's fetch isn't called with this client as `this`.
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  }

  /**
   * `fetch` is called synchronously, before the first `await`, so a call made from a
   * `pagehide` handler goes out before the page is gone.
   */
  async request(method: string, path: string, options: RequestOptions = {}): Promise<HttpResponse> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Aborts the fetch, and also settles the request if a fetch or body ignores the abort.
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ServiceError('server_unavailable'));
      }, REQUEST_TIMEOUT_MS);
    });
    try {
      return await Promise.race([this.send(method, path, options, controller.signal), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async send(method: string, path: string, options: RequestOptions, signal: AbortSignal): Promise<HttpResponse> {
    const headers: Record<string, string> = {};
    if (options.token !== undefined) headers.Authorization = `Bearer ${options.token}`;
    let body: string | undefined;
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body,
        keepalive: options.keepalive,
        signal,
      });
    } catch {
      throw new ServiceError('server_unavailable');
    }
    const parsed = await readJson(response);
    if (response.ok) {
      if (parsed === INVALID) throw new ServiceError('server_unavailable');
      return { status: response.status, body: parsed };
    }
    throw toServiceError(parsed === INVALID ? undefined : parsed);
  }
}

const INVALID = Symbol('invalid body');

/** The body as JSON, `undefined` for an empty one, or `INVALID` when it can't be read. */
async function readJson(response: Response): Promise<unknown> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    // The connection broke or the timeout aborted while the body was arriving.
    return INVALID;
  }
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return INVALID;
  }
}

function toServiceError(body: unknown): ServiceError {
  if (isRecord(body) && typeof body.code === 'string' && typeof body.message === 'string') {
    if (KNOWN_CODES.has(body.code)) return new ServiceError(body.code as ServiceErrorCode, body.message);
    return new ServiceError('server_unavailable', body.message);
  }
  return new ServiceError('server_unavailable');
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Returns `value` as `T` when `check` accepts it, or throws `server_unavailable`: a 2xx body
 * that isn't what `openapi.yaml` describes means something other than our server answered.
 */
export function expectShape<T>(value: unknown, check: (value: Record<string, unknown>) => boolean): T {
  if (!isRecord(value) || !check(value)) throw new ServiceError('server_unavailable');
  return value as T;
}
