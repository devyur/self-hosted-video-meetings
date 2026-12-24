import { mkdir, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { HOST_PORT_VAR, PARTICIPANT_PORT_VAR, type ServerConfig } from './config.js';
import { defaultErrorLogger, errorHandlingOptions, installErrorHandling, type ErrorLogger } from './error-handler.js';
import { createEventHub, registerEventRoutes, type EventHub, type SocketTimings } from './events.js';
import { createParticipantRegistry, type ParticipantRegistry } from './participants.js';
import { registerRoomRoutes, type RoomRoutesDeps } from './rooms.js';
import { registerSessionRoutes } from './session.js';
import { databaseFile, openStore, StoreOpenError, type Store } from './store/index.js';
import { AJV_OPTIONS, installValidation } from './validation.js';

/**
 * Both ports listen on the loopback address only. Fixed in code on purpose: `tailscale serve`
 * reaches the participant port here, and the host port must never be reachable from outside
 * the PC (spec sections 5 and 8). `localhost` is not used because it can resolve to ::1.
 */
export const BIND_ADDRESS = '127.0.0.1';

export type PortName = 'participant' | 'host';

export interface RouteInfo {
  method: string | string[];
  url: string;
}

export interface AppOptions {
  /** Called for every route the app registers; tests use it to list the routes. */
  onRoute?: (route: RouteInfo) => void;
  /** Where unexpected errors are written (default: stderr); tests capture it. */
  logError?: ErrorLogger;
}

export interface ParticipantAppOptions extends AppOptions {
  /**
   * The store and the participant registry for the room routes (#6) and the session routes
   * (#7), and the clock for the session routes (default `Date.now`). `startServer` always
   * gives them; without them the app has only its health endpoint (tests of errors and
   * validation build such apps). `events` is the live-events hub (#8); without it the app
   * makes its own.
   */
  rooms?: Omit<RoomRoutesDeps, 'events'> & { now?: () => number; events?: EventHub };
}

/**
 * The longest path parameter the router accepts (Fastify's default is 100). Longer ones get
 * the unknown-path 404. Raised so that a long join token still reaches the room routes and
 * gets the same 404 as any other token that isn't a room (#6); request headers, the URL
 * included, are limited to 16 KiB anyway.
 */
export const MAX_PARAM_LENGTH = 1024;

const healthSchema = {
  response: {
    200: {
      type: 'object',
      required: ['status', 'port'],
      additionalProperties: false,
      properties: {
        status: { type: 'string', const: 'ok' },
        port: { type: 'string', enum: ['participant', 'host'] },
      },
    },
  },
} as const;

/**
 * The setup both ports share. Errors and validation (#4) are configured here, once, so no
 * route can opt out:
 *
 * - every error is an `openapi.yaml` `Error` body (`error-handler.ts`); endpoints throw
 *   `ApiError` or `unwrap()` a shared-rule result, never build an error response by hand;
 * - route schemas check shape only (required fields, types, no unknown fields, enums); the
 *   shared rules check lengths, ranges and trimming after validation, so the server and the
 *   mock give the same message for the same input. See `validation.ts`.
 */
function createApp(options: AppOptions): FastifyInstance {
  const logError = options.logError ?? defaultErrorLogger;
  const app = Fastify({
    logger: false,
    // On close, drop keep-alive connections that are idle, so stopping never waits for them.
    forceCloseConnections: 'idle',
    // Refuse request bodies with `__proto__` or `constructor.prototype` keys instead of
    // stripping or ignoring them. Fastify's defaults for these have changed between versions
    // (older ones ignored `constructor`), so both are set here rather than relying on them.
    onProtoPoisoning: 'error',
    onConstructorPoisoning: 'error',
    ajv: { customOptions: AJV_OPTIONS },
    routerOptions: { maxParamLength: MAX_PARAM_LENGTH },
    // Bad URLs, unparseable requests and requests while stopping get Error bodies too.
    ...errorHandlingOptions(logError),
  });
  // Bodies are JSON only. Fastify also parses text/plain by default, which would hand a
  // string to the route; without it, text/plain is refused with "Send the request body as JSON."
  app.removeContentTypeParser('text/plain');
  installErrorHandling(app, logError);
  installValidation(app);
  const { onRoute } = options;
  if (onRoute) app.addHook('onRoute', (route) => onRoute({ method: route.method, url: route.url }));
  return app;
}

/**
 * The participant port: the meeting app, rooms, session and media (later issues). Published
 * by `tailscale serve`, so it must never get a `/api/host` route. Separate Fastify instances
 * per port mean a route can't end up on both by accident.
 */
export function buildParticipantApp(options: ParticipantAppOptions = {}): FastifyInstance {
  const app = createApp(options);
  app.get('/api/health', { schema: healthSchema }, async () => ({
    status: 'ok',
    port: 'participant',
  }));
  if (options.rooms) {
    const { store, participants, now } = options.rooms;
    const events = options.rooms.events ?? createEventHub({ store, participants, now, logError: options.logError });
    registerRoomRoutes(app, { store, participants, events });
    registerSessionRoutes(app, { store, participants, events });
    registerEventRoutes(app, events, options.logError);
  }
  return app;
}

/** The host port: the dashboard and `/api/host`. Loopback only, never published. */
export function buildHostApp(options: AppOptions = {}): FastifyInstance {
  const app = createApp(options);
  app.get('/api/host/health', { schema: healthSchema }, async () => ({
    status: 'ok',
    port: 'host',
  }));
  return app;
}

export interface BoundAddress {
  address: string;
  family: string;
  port: number;
  url: string;
}

export interface RunningServer {
  participant: BoundAddress;
  host: BoundAddress;
  dataDir: string;
  /**
   * Rooms and host settings in `<dataDir>/meetings.db` (#5), for the routes of #6, #17 and
   * #18 to use. Open while the server runs; `stop()` closes it.
   */
  store: Store;
  /**
   * Who is in each room right now, with their session tokens (#6). In memory only: a new
   * start begins with every room empty. For the session endpoints (#7) and the WebSocket (#8).
   */
  participants: ParticipantRegistry;
  /**
   * The live events on the WebSocket (#8): the removal path (`endSession`) and closing a
   * room's sockets (`closeRoom`, for #15 and #17).
   */
  events: EventHub;
  /**
   * Closes both ports, then the database. Every socket is closed with 1001 first (and
   * terminated if it doesn't answer), and every socket timer is cancelled. Safe to call more
   * than once.
   */
  stop(): Promise<void>;
}

export interface StartOptions {
  /**
   * The server's clock, milliseconds since the epoch: the store's, and the session routes'
   * (`emptySince` when the last person leaves). Default `Date.now`.
   */
  now?: () => number;
  /** Where unexpected request errors are written (default: stderr); tests capture it. */
  logError?: ErrorLogger;
  /**
   * The socket's server-side timings and backpressure limit (#8), each defaulting to
   * `DEFAULT_SOCKET_TIMINGS`. Tests set them to milliseconds.
   */
  socketTimings?: Partial<SocketTimings>;
}

/** A start failure with a message meant for the person running the server. */
export class StartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StartError';
  }
}

const portVars: Record<PortName, string> = {
  participant: PARTICIPANT_PORT_VAR,
  host: HOST_PORT_VAR,
};

/**
 * Creates the data folder, opens the database in it, then starts both ports. If anything
 * fails, nothing is left listening, the database is closed again and the error is a
 * `StartError`.
 */
export async function startServer(config: ServerConfig, options: StartOptions = {}): Promise<RunningServer> {
  if (config.participantPort !== 0 && config.participantPort === config.hostPort) {
    throw new StartError(
      `The participant and host ports must differ, but both are ${config.participantPort}.`,
    );
  }
  await ensureDataDir(config.dataDir);

  // Opened before listening, so no request can arrive before the data is there.
  const store = openServerStore(databaseFile(config.dataDir), options);
  const participants = createParticipantRegistry();
  const { logError, now } = options;
  const events = createEventHub({ store, participants, now, logError, timings: options.socketTimings });
  const participantApp = buildParticipantApp({ logError, rooms: { store, participants, now, events } });
  const hostApp = buildHostApp({ logError });
  const closeBoth = () =>
    Promise.all([participantApp.close(), hostApp.close()]).then(() => undefined);

  let participant: BoundAddress;
  let host: BoundAddress;
  try {
    participant = await listen(participantApp, 'participant', config.participantPort);
    host = await listen(hostApp, 'host', config.hostPort);
  } catch (error) {
    await closeBoth().catch(() => undefined);
    store.close();
    throw error;
  }

  let stopping: Promise<void> | undefined;
  return {
    participant,
    host,
    dataDir: config.dataDir,
    store,
    participants,
    events,
    // Ports first, so no request is still using the database when it closes (the participant
    // app's preClose stops the sockets and their timers). The database is closed even if
    // closing a port failed.
    stop: () => (stopping ??= closeBoth().finally(() => store.close())),
  };
}

async function listen(app: FastifyInstance, name: PortName, port: number): Promise<BoundAddress> {
  try {
    await app.listen({ host: BIND_ADDRESS, port });
  } catch (error) {
    throw new StartError(describeListenError(name, port, error));
  }
  const { address, family, port: boundPort } = app.server.address() as AddressInfo;
  return { address, family, port: boundPort, url: `http://${address}:${boundPort}` };
}

function describeListenError(name: PortName, port: number, error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  const change = `set ${portVars[name]} to another port`;
  if (code === 'EADDRINUSE') {
    return `The ${name} port ${port} is already in use. Close the program using it, or ${change}.`;
  }
  if (code === 'EACCES') {
    return `Not allowed to use the ${name} port ${port}. ${capitalize(change)}.`;
  }
  return `Couldn't open the ${name} port ${port}: ${(error as Error).message}. You can ${change}.`;
}

function openServerStore(file: string, options: StartOptions): Store {
  try {
    return openStore({ file, now: options.now });
  } catch (error) {
    if (error instanceof StoreOpenError) throw new StartError(error.message);
    throw new StartError(`Couldn't open the database file "${file}": ${(error as Error).message}.`);
  }
}

async function ensureDataDir(dir: string): Promise<void> {
  try {
    await mkdir(dir, { recursive: true });
    if (!(await stat(dir)).isDirectory()) throw Object.assign(new Error(), { code: 'EEXIST' });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const reason =
      code === 'EEXIST'
        ? 'a file with that name already exists'
        : code === 'ENOTDIR'
          ? 'part of the path is a file, not a folder'
          : code === 'EACCES' || code === 'EPERM'
            ? 'permission denied'
            : (error as Error).message;
    throw new StartError(`Couldn't create the data folder "${dir}": ${reason}.`);
  }
}

/** What the CLI prints after a successful start. */
export function startupLines(server: RunningServer): string[] {
  return [
    `Participant port: ${server.participant.url} (publish with tailscale serve)`,
    `Host port: ${server.host.url} (this PC only)`,
    `Data folder: ${server.dataDir}`,
  ];
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
