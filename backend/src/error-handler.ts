/**
 * Turns everything that can go wrong in a request into an `openapi.yaml` `Error` response
 * (#4). Installed once by `createApp` in `server.ts`, so both ports get it and no route can
 * opt out.
 *
 * Fastify answers some failures itself, outside `setErrorHandler`, each with its own body
 * shape. All of them are routed here:
 *
 * - `frameworkErrors`: a URL with a bad percent-encoding (`/%zz`), a path parameter over
 *   the length limit, a failing route constraint;
 * - `clientErrorHandler`: requests Node's HTTP parser refuses before Fastify sees them
 *   (a garbage request line, `Content-Length: abc`, headers over 16 KiB);
 * - `return503OnClosing`: requests that arrive on an open connection while the server stops;
 * - Node's own Host-header check, which answers an HTTP/1.1 request without `Host` with an
 *   empty 400.
 */
import type { Socket } from 'node:net';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest, FastifyServerOptions } from 'fastify';
import { ApiError, NO_ROUTE_MESSAGE, retryAfterHeader, UNEXPECTED_ERROR_MESSAGE } from './errors.js';
import { describeSchemaError, type SchemaError } from './validation.js';

/** Writes one line (possibly multi-line, with a stack) about an unexpected error. */
export type ErrorLogger = (line: string) => void;

export const defaultErrorLogger: ErrorLogger = (line) => console.error(line);

/** What Fastify's own request errors look like (`FST_ERR_*`, validation errors). */
interface FastifyLikeError {
  code?: unknown;
  statusCode?: unknown;
  validation?: SchemaError[];
  /** Which part of the request failed its schema: `body`, `querystring`, `params`, `headers`. */
  validationContext?: unknown;
}

/**
 * Fastify's errors while reading the body, turned into `invalid_input` with a readable
 * message instead of Fastify's own status (413, 415) and wording.
 */
const BODY_ERRORS: Record<string, string> = {
  FST_ERR_CTP_INVALID_JSON_BODY: "The request body isn't valid JSON.",
  FST_ERR_CTP_EMPTY_JSON_BODY: "The request body isn't valid JSON.",
  FST_ERR_CTP_INVALID_MEDIA_TYPE: 'Send the request body as JSON.',
  FST_ERR_CTP_BODY_TOO_LARGE: 'The request is too large.',
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: "The request body couldn't be read.",
};

/** The message for a request that arrives while the server is stopping. */
export const STOPPING_MESSAGE = "The host's server is stopping. Try again in a moment.";

/** The Fastify constructor options that route Fastify's own error responses through here. */
export function errorHandlingOptions(
  logError: ErrorLogger,
): Pick<FastifyServerOptions, 'frameworkErrors' | 'clientErrorHandler' | 'return503OnClosing'> & {
  http: { requireHostHeader: false };
} {
  return {
    // Checked in the onRequest hook instead, with an Error body (see installErrorHandling).
    http: { requireHostHeader: false },
    frameworkErrors: (error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
      if (error.code === 'FST_ERR_BAD_URL' || error.code === 'FST_ERR_MAX_PARAM_LENGTH') {
        // A URL that can't be decoded, or a path parameter longer than any real one, matches
        // no route: the same 404 as any unknown path, so a probe learns nothing from it (and
        // the URL, which can hold a join token, is never echoed).
        sendApiError(reply, new ApiError('not_found', NO_ROUTE_MESSAGE));
        return;
      }
      logError(`Unexpected error in ${request.method} (no route): ${error.stack ?? error.message}`);
      sendApiError(reply, new ApiError('server_unavailable', UNEXPECTED_ERROR_MESSAGE), 500);
    },
    clientErrorHandler: answerClientError,
    // Handled by the onRequest hook in installErrorHandling instead, with an Error body.
    return503OnClosing: false,
  };
}

export function installErrorHandling(app: FastifyInstance, logError: ErrorLogger): void {
  let stopping = false;
  app.addHook('preClose', async () => {
    stopping = true;
  });
  app.addHook('onRequest', async (request) => {
    if (stopping) throw new ApiError('server_unavailable', STOPPING_MESSAGE);
    // HTTP/1.1 requires a Host header. Node checks this itself but answers with an empty 400,
    // so `createApp` turns Node's check off (`requireHostHeader: false`) and it is done here.
    if (request.raw.httpVersion === '1.1' && request.headers.host === undefined) {
      throw new ApiError('invalid_input', 'The request has no Host header.');
    }
  });

  app.setNotFoundHandler((_request, reply) => sendApiError(reply, new ApiError('not_found', NO_ROUTE_MESSAGE)));

  app.setErrorHandler((error: unknown, request, reply) => {
    const apiError = toApiError(error, request);
    if (apiError) {
      sendApiError(reply, apiError);
      return;
    }
    // Anything else is a bug or a failure we didn't plan for. Log the route pattern, never
    // the raw URL: it can contain a join token.
    const route = request.routeOptions.url ?? '(no route)';
    const detail = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
    logError(`Unexpected error in ${request.method} ${route}: ${detail}`);
    // 500 with the server_unavailable code, so the client says "try again". A deliberate
    // server_unavailable (stopping, restarting) is a 503.
    sendApiError(reply, new ApiError('server_unavailable', UNEXPECTED_ERROR_MESSAGE), 500);
  });
}

/** The ApiError for an error we expect (thrown on purpose, or a bad request), else undefined. */
function toApiError(error: unknown, request: FastifyRequest): ApiError | undefined {
  // "Try again later" (the server stopping) is true for unknown paths too; it wins over the 404.
  if (error instanceof ApiError && error.code === 'server_unavailable') return error;
  // A path without a route stays a 404 even if its body was bad, so a POST to an unknown
  // path looks the same whatever it sends.
  if (request.is404) return new ApiError('not_found', NO_ROUTE_MESSAGE);
  if (error instanceof ApiError) return error;

  const fastifyError = (error ?? {}) as FastifyLikeError;
  if (Array.isArray(fastifyError.validation) && fastifyError.validation.length > 0) {
    const context = fastifyError.validationContext;
    const schema =
      typeof context === 'string' ? (request.routeOptions.schema as Record<string, unknown> | undefined)?.[context] : undefined;
    return new ApiError('invalid_input', describeSchemaError(fastifyError.validation[0], schema));
  }
  if (typeof fastifyError.code === 'string' && Object.hasOwn(BODY_ERRORS, fastifyError.code)) {
    return new ApiError('invalid_input', BODY_ERRORS[fastifyError.code]);
  }
  if (typeof fastifyError.code === 'string' && fastifyError.code.startsWith('FST_ERR_CTP_')) {
    return new ApiError('invalid_input', "The request body couldn't be read.");
  }
  return undefined;
}

/** Sends an `ApiError` as the response, with its code's status unless one is given. */
function sendApiError(reply: FastifyReply, error: ApiError, status = error.status): void {
  reply.code(status);
  reply.header('content-type', 'application/json; charset=utf-8');
  if (error.retryAfterSeconds !== undefined) {
    reply.header('retry-after', retryAfterHeader(error.retryAfterSeconds));
  } else {
    reply.removeHeader('retry-after');
  }
  // Stringified here, so a route's response schema can never reshape or fail on the body.
  reply.send(JSON.stringify(errorBody(error)));
}

function errorBody(error: ApiError): { code: string; message: string } {
  return { code: error.code, message: error.message };
}

/** The sentence for each kind of request Node's HTTP parser refuses. */
export function clientErrorMessage(code: string | undefined): string {
  if (code === 'HPE_HEADER_OVERFLOW') return 'The request headers are too large.';
  if (code === 'ERR_HTTP_REQUEST_TIMEOUT') return 'The request took too long to arrive.';
  return "The request couldn't be read.";
}

/**
 * Node's `clientError`: the request couldn't be parsed, so no route, hook or Fastify reply
 * exists. Writes a 400 `invalid_input` Error body straight to the socket and closes it.
 * When nothing can be written (the connection was reset or is already closed, or a response
 * on this connection has already started), the connection is only closed, as Node does.
 */
function answerClientError(error: Error & { code?: string }, socket: Socket): void {
  if (error.code === 'ECONNRESET' || socket.destroyed) return;
  const current = (socket as Socket & { _httpMessage?: { headersSent?: boolean } })._httpMessage;
  if (socket.writable && !current?.headersSent) {
    const body = JSON.stringify(errorBody(new ApiError('invalid_input', clientErrorMessage(error.code))));
    socket.write(
      'HTTP/1.1 400 Bad Request\r\n' +
        'Content-Type: application/json; charset=utf-8\r\n' +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        'Connection: close\r\n\r\n' +
        body,
    );
  }
  socket.destroy(error);
}
