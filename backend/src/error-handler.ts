/**
 * Turns everything that can go wrong in a request into an `openapi.yaml` `Error` response
 * (#4). Installed once by `createApp` in `server.ts`, so both ports get it and no route can
 * opt out.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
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

export function installErrorHandling(app: FastifyInstance, logError: ErrorLogger): void {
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
  // A path without a route stays a 404 even if its body was bad, so a POST to an unknown
  // path looks the same whatever it sends.
  if (request.is404) return new ApiError('not_found', NO_ROUTE_MESSAGE);
  if (error instanceof ApiError) return error;

  const fastifyError = (error ?? {}) as FastifyLikeError;
  if (Array.isArray(fastifyError.validation) && fastifyError.validation.length > 0) {
    return new ApiError('invalid_input', describeSchemaError(fastifyError.validation[0]));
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
  reply.send(JSON.stringify({ code: error.code, message: error.message }));
}
