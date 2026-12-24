/**
 * Live room events over the WebSocket on the participant port (#8): `GET
 * /api/session/events`, as `openapi.yaml` (`sessionEvents`, `ClientSocketMessage`,
 * `ServerSocketMessage`, `SessionEvent`) and the frontend mock's events describe them.
 *
 * Two parts:
 *
 * - the hub (`createEventHub`): who has an authenticated socket, each session's grace timer,
 *   sending `participant-joined`, `participant-updated` and `participant-left`, and the one
 *   removal path (`endSession`) that both `DELETE /api/session` and the grace period's end
 *   go through;
 * - the route (`registerEventRoutes`): `@fastify/websocket`, registered on the participant
 *   app only, so the upgrade goes through Fastify's routing and hooks.
 *
 * Nothing a client sends is ever logged: not the token, not the message text, not the
 * upgrade URL (which could carry a token in its query string).
 */
import websocket, { type WebSocket } from '@fastify/websocket';
import type { IncomingMessage } from 'node:http';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { defaultErrorLogger, type ErrorLogger } from './error-handler.js';
import { ApiError, NO_ROUTE_MESSAGE } from './errors.js';
import type { ParticipantRegistry } from './participants.js';
import {
  SESSION_GRACE_MS,
  SOCKET_AUTH_TIMEOUT_MS,
  SOCKET_PING_TIMEOUT_MS,
} from './shared/rules.js';
import { toParticipant } from './snapshot.js';
import type { Store } from './store/index.js';

export const EVENTS_PATH = '/api/session/events';

/** The largest message a client may send (the largest real one, a 64 KiB SDP in JSON, fits easily). */
export const MAX_SOCKET_MESSAGE_BYTES = 256 * 1024;
/** Unsent data after which a socket is dropped as too slow. */
export const MAX_SOCKET_BUFFERED_BYTES = 1024 * 1024;
/** How long `stop()` waits for clients to answer the 1001 close before terminating them. */
export const STOP_CLOSE_WAIT_MS = 500;

/** The socket's close codes (`openapi.yaml` `sessionEvents`). */
export const CloseCode = {
  /** The server is stopping. */
  goingAway: 1001,
  /** A malformed message after `ready`. */
  policyViolation: 1008,
  /** A message over `MAX_SOCKET_MESSAGE_BYTES` (sent by `ws` itself). */
  tooBig: 1009,
  /** Token missing, wrong or ended; also after leaving. */
  notInRoom: 4001,
  /** The room is gone. */
  roomGone: 4004,
  /** No ping in time. */
  pingTimeout: 4008,
  /** The same session opened a newer socket. */
  replaced: 4009,
} as const;

/** The server-side timings; `startServer`'s `socketTimings` option overrides them in tests. */
export interface SocketTimings {
  /** Wait for `auth` (default `SOCKET_AUTH_TIMEOUT_MS`). */
  authTimeoutMs: number;
  /** Wait for each `ping` after `ready` (default `SOCKET_PING_TIMEOUT_MS`). */
  pingTimeoutMs: number;
  /** A session without an authenticated socket ends after this (default `SESSION_GRACE_MS`). */
  graceMs: number;
  /** Unsent data over this drops the socket (default `MAX_SOCKET_BUFFERED_BYTES`). */
  maxBufferedBytes: number;
}

export const DEFAULT_SOCKET_TIMINGS: Readonly<SocketTimings> = Object.freeze({
  authTimeoutMs: SOCKET_AUTH_TIMEOUT_MS,
  pingTimeoutMs: SOCKET_PING_TIMEOUT_MS,
  graceMs: SESSION_GRACE_MS,
  maxBufferedBytes: MAX_SOCKET_BUFFERED_BYTES,
});

/** Client messages accepted after `ready` and ignored until #24 implements media. */
const IGNORED_FOR_NOW = new Set(['media-offer', 'media-answer', 'media-candidate', 'media-preference']);

export interface EventHubDeps {
  store: Store;
  participants: ParticipantRegistry;
  /** The server's clock, for `emptySince` when the last person leaves. Default `Date.now`. */
  now?: () => number;
  logError?: ErrorLogger;
  timings?: Partial<SocketTimings>;
}

export interface EventHub {
  /**
   * After a join has added the person (same synchronous step): starts their grace timer and
   * sends `participant-joined` to everyone else in the room.
   */
  joined(sessionToken: string): void;
  /** After a successful `PATCH /api/session/me`: `participant-updated` to everyone in the room, the sender included. */
  updated(sessionToken: string): void;
  /**
   * The one removal path, for `DELETE /api/session` and the grace period's end. With no
   * `await` between them: the lookup, the room's `emptySince` when this is the last person,
   * the removal (which ends the token), `participant-left` to the others, and closing the
   * person's own socket with 4001. Returns whether anyone was removed; a token that isn't
   * found changes and sends nothing. If the store write throws, nothing has changed and
   * nothing was sent, and the error is thrown on.
   */
  endSession(sessionToken: string): boolean;
  /** Closes every socket of a room with `code` (4004 when it is deleted, #15 and #17). */
  closeRoom(roomId: string, code: number): void;
  /** Accepts a new socket (the route's handler). */
  accept(socket: WebSocket): void;
  /**
   * Stops for good: cancels every auth, ping and grace timer, closes every socket with 1001
   * (terminating those that don't answer within `STOP_CLOSE_WAIT_MS`) and sends no events.
   * Run by the participant app's `preClose`, before the database closes.
   */
  stop(): Promise<void>;
}

/** One open socket. */
interface Connection {
  ws: WebSocket;
  /** `auth`: waiting for the first message; `ready`: authenticated; `closed`: closing or closed. */
  state: 'auth' | 'ready' | 'closed';
  /** Set once authenticated. */
  sessionToken?: string;
  authTimer?: NodeJS.Timeout;
  pingTimer?: NodeJS.Timeout;
  /** Resolves when the socket has closed. */
  closed: Promise<void>;
}

/** One session (a person in a room), as far as sockets are concerned. */
interface SessionEntry {
  roomId: string;
  participantId: string;
  /** Its authenticated socket, if it has one. */
  socket?: Connection;
  /** Runs while it has none. */
  graceTimer?: NodeJS.Timeout;
}

type Message = Record<string, unknown>;

function textOf(data: Buffer | ArrayBuffer | Buffer[]): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data).toString('utf8');
}

/** A JSON object (not an array, not null) from a text frame, or `undefined`. */
function parseObject(data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean): Message | undefined {
  if (isBinary) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(textOf(data));
  } catch {
    return undefined;
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Message) : undefined;
}

/**
 * The token from a first message that is exactly `{"type":"auth","token":"<string>"}`, with no
 * other fields, or `undefined`. The token is taken as sent: no trimming, no case change.
 */
export function authTokenOf(data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean): string | undefined {
  const message = parseObject(data, isBinary);
  if (!message) return undefined;
  const keys = Object.keys(message);
  if (keys.length !== 2 || !Object.hasOwn(message, 'type') || !Object.hasOwn(message, 'token')) return undefined;
  if (message.type !== 'auth' || typeof message.token !== 'string') return undefined;
  return message.token;
}

function describeError(error: unknown): string {
  return error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
}

export function createEventHub(deps: EventHubDeps): EventHub {
  const { store, participants } = deps;
  const now = deps.now ?? Date.now;
  const logError = deps.logError ?? defaultErrorLogger;
  const timings: SocketTimings = { ...DEFAULT_SOCKET_TIMINGS, ...deps.timings };

  const sessions = new Map<string, SessionEntry>();
  const connections = new Set<Connection>();
  let stopping = false;

  const clearConnectionTimers = (conn: Connection) => {
    clearTimeout(conn.authTimer);
    clearTimeout(conn.pingTimer);
    conn.authTimer = undefined;
    conn.pingTimer = undefined;
  };

  /** Starts closing a socket with `code`, once; nothing more is sent to it or read from it. */
  const closeConnection = (conn: Connection, code: number) => {
    if (conn.state === 'closed') return;
    conn.state = 'closed';
    clearConnectionTimers(conn);
    conn.ws.close(code);
  };

  /** Drops a socket at once, without a close handshake. */
  const dropConnection = (conn: Connection) => {
    conn.state = 'closed';
    clearConnectionTimers(conn);
    conn.ws.terminate();
  };

  /** Sends to an authenticated socket; one that has too much unsent data is dropped. */
  const send = (conn: Connection, message: Message) => {
    if (conn.state !== 'ready' || conn.ws.readyState !== conn.ws.OPEN) return;
    conn.ws.send(JSON.stringify(message));
    // A client that stopped reading: drop it rather than buffer without limit. Its grace
    // timer starts when the close event arrives, and it can reconnect.
    if (conn.ws.bufferedAmount > timings.maxBufferedBytes) dropConnection(conn);
  };

  /** Sends to every authenticated socket in the room, each with its own copy. */
  const broadcast = (roomId: string, build: (receiverId: string) => Message, exceptToken?: string) => {
    for (const [sessionToken, entry] of sessions) {
      if (entry.roomId !== roomId || sessionToken === exceptToken || !entry.socket) continue;
      send(entry.socket, build(entry.participantId));
    }
  };

  const startGrace = (sessionToken: string, entry: SessionEntry) => {
    clearTimeout(entry.graceTimer);
    entry.graceTimer = undefined;
    if (stopping) return;
    entry.graceTimer = setTimeout(() => {
      entry.graceTimer = undefined;
      try {
        endSession(sessionToken);
      } catch (error) {
        // The store write failed, so the person is still in the room. Try again later, so
        // they aren't stuck there for ever. The token is never logged.
        logError(`Couldn't end a session after its grace period: ${describeError(error)}`);
        if (sessions.get(sessionToken) === entry && !entry.socket) startGrace(sessionToken, entry);
      }
    }, timings.graceMs);
  };

  const endSession = (sessionToken: string): boolean => {
    const found = participants.findBySessionToken(sessionToken);
    if (!found) return false;
    // Written before the person is removed, so if the write fails they are still in the
    // room with a working token and socket, and nothing has been sent. `false` (the room
    // was deleted from the store) is fine: there is nothing to mark.
    if (participants.count(found.roomId) === 1) store.rooms.setEmptySince(found.roomId, now());
    participants.remove(sessionToken);
    const entry = sessions.get(sessionToken);
    sessions.delete(sessionToken);
    if (entry) clearTimeout(entry.graceTimer);
    const participantId = found.participant.id;
    broadcast(found.roomId, () => ({ type: 'participant-left', participantId }));
    if (entry?.socket) closeConnection(entry.socket, CloseCode.notInRoom);
    return true;
  };

  const armPingTimer = (conn: Connection) => {
    clearTimeout(conn.pingTimer);
    conn.pingTimer = setTimeout(() => closeConnection(conn, CloseCode.pingTimeout), timings.pingTimeoutMs);
  };

  const authenticate = (conn: Connection, data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
    clearTimeout(conn.authTimer);
    conn.authTimer = undefined;
    const sessionToken = authTokenOf(data, isBinary);
    const found = sessionToken === undefined ? undefined : participants.findBySessionToken(sessionToken);
    if (sessionToken === undefined || !found) return closeConnection(conn, CloseCode.notInRoom);
    // A room deleted from the store (by the host, #17) while the registry still lists the person.
    if (!store.rooms.getById(found.roomId)) return closeConnection(conn, CloseCode.roomGone);

    let entry = sessions.get(sessionToken);
    if (!entry) {
      entry = { roomId: found.roomId, participantId: found.participant.id };
      sessions.set(sessionToken, entry);
    }
    const older = entry.socket;
    entry.socket = conn;
    conn.sessionToken = sessionToken;
    conn.state = 'ready';
    clearTimeout(entry.graceTimer);
    entry.graceTimer = undefined;
    // The same session on a newer socket (a duplicated tab, or a reconnect that overtook a
    // socket the server still thinks is open): the older one goes, with no events and no
    // grace timer, since the session never lost its socket.
    if (older) closeConnection(older, CloseCode.replaced);
    send(conn, { type: 'ready' });
    armPingTimer(conn);
  };

  const onMessage = (conn: Connection, data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
    if (stopping || conn.state === 'closed') return;
    if (conn.state === 'auth') return authenticate(conn, data, isBinary);
    const message = parseObject(data, isBinary);
    const type = message?.type;
    if (type === 'ping') {
      send(conn, { type: 'pong' });
      if (conn.state === 'ready') armPingTimer(conn);
      return;
    }
    if (typeof type === 'string' && IGNORED_FOR_NOW.has(type)) return;
    // Not JSON, not an object, binary, no or an unknown `type`, or a second `auth`.
    closeConnection(conn, CloseCode.policyViolation);
  };

  const onClose = (conn: Connection) => {
    connections.delete(conn);
    conn.state = 'closed';
    clearConnectionTimers(conn);
    const { sessionToken } = conn;
    if (sessionToken === undefined || stopping) return;
    const entry = sessions.get(sessionToken);
    // Only the session's current socket starts its grace timer: a replaced socket, or one
    // whose session has ended, doesn't.
    if (entry?.socket !== conn) return;
    entry.socket = undefined;
    startGrace(sessionToken, entry);
  };

  return {
    joined(sessionToken) {
      const found = participants.findBySessionToken(sessionToken);
      if (!found) return;
      const entry: SessionEntry = { roomId: found.roomId, participantId: found.participant.id };
      sessions.set(sessionToken, entry);
      // From the join until the first `ready`: a browser that crashes right after joining
      // leaves no ghost.
      startGrace(sessionToken, entry);
      const record = found.participant;
      broadcast(
        found.roomId,
        (receiverId) => ({ type: 'participant-joined', participant: toParticipant(record, receiverId) }),
        sessionToken,
      );
    },

    updated(sessionToken) {
      const found = participants.findBySessionToken(sessionToken);
      if (!found) return;
      const record = found.participant;
      broadcast(found.roomId, (receiverId) => ({ type: 'participant-updated', participant: toParticipant(record, receiverId) }));
    },

    endSession,

    closeRoom(roomId, code) {
      for (const entry of sessions.values()) {
        if (entry.roomId === roomId && entry.socket) closeConnection(entry.socket, code);
      }
    },

    accept(ws) {
      if (stopping) {
        ws.terminate();
        return;
      }
      let resolveClosed!: () => void;
      const conn: Connection = { ws, state: 'auth', closed: new Promise<void>((resolve) => (resolveClosed = resolve)) };
      connections.add(conn);
      conn.authTimer = setTimeout(() => closeConnection(conn, CloseCode.notInRoom), timings.authTimeoutMs);
      ws.on('message', (data, isBinary) => {
        try {
          onMessage(conn, data, isBinary);
        } catch (error) {
          // A bug or a failed store read. Only the route and the error: never the message,
          // which can hold the token.
          logError(`Unexpected error in WebSocket ${EVENTS_PATH}: ${describeError(error)}`);
          dropConnection(conn);
        }
      });
      ws.on('close', () => {
        onClose(conn);
        resolveClosed();
      });
    },

    async stop() {
      if (stopping) return;
      stopping = true;
      for (const entry of sessions.values()) {
        clearTimeout(entry.graceTimer);
        entry.graceTimer = undefined;
      }
      const open = [...connections];
      for (const conn of open) {
        clearConnectionTimers(conn);
        conn.state = 'closed';
        // Also sockets already closing with another code: 1001 is ignored for those.
        conn.ws.close(CloseCode.goingAway);
      }
      let timer: NodeJS.Timeout | undefined;
      const waited = new Promise<void>((resolve) => (timer = setTimeout(resolve, STOP_CLOSE_WAIT_MS)));
      await Promise.race([Promise.all(open.map((conn) => conn.closed)), waited]);
      clearTimeout(timer);
      // A client that never answers the close handshake doesn't hold up the stop.
      for (const conn of connections) conn.ws.terminate();
      await Promise.all(open.map((conn) => conn.closed));
    },
  };
}

/**
 * `GET /api/session/events` on the participant app. `@fastify/websocket` is registered in
 * its own scope, with only this route, so its handler override touches nothing else; a
 * root hook answers an upgrade to any other path or method with the usual 404 (never a
 * 101), and closes the connection afterwards.
 */
export function registerEventRoutes(app: FastifyInstance, hub: EventHub, logError: ErrorLogger = defaultErrorLogger): void {
  // Node sets `upgrade` on requests that arrive through the server's 'upgrade' event (only
  // while the plugin listens to it; after its preClose, an upgrade is a plain request).
  const isUpgrade = (request: FastifyRequest) => (request.raw as IncomingMessage & { upgrade?: boolean }).upgrade === true;
  app.addHook('onRequest', async (request) => {
    if (isUpgrade(request) && !(request.method === 'GET' && request.routeOptions.url === EVENTS_PATH)) {
      throw new ApiError('not_found', NO_ROUTE_MESSAGE);
    }
  });
  app.addHook('onResponse', async (request) => {
    // An upgrade answered with HTTP (an error) has no HTTP connection to go back to.
    if (isUpgrade(request)) request.raw.socket.destroy();
  });

  app.register(async (scope) => {
    await scope.register(websocket, {
      options: { maxPayload: MAX_SOCKET_MESSAGE_BYTES },
      // Instead of the plugin's own, which closes without a code and waits for nobody.
      preClose: async () => {
        await hub.stop();
        scope.websocketServer.close();
      },
      // Errors on an open socket come from `ws` (a frame over the limit, bad UTF-8, a reset
      // connection), which closes the socket itself with the right code. Nothing to log:
      // they are the client's or the network's. Anything else is unexpected.
      errorHandler: (error, socket) => {
        if (typeof (error as NodeJS.ErrnoException).code === 'string') return;
        logError(`Unexpected error in WebSocket ${EVENTS_PATH}: ${describeError(error)}`);
        socket.terminate();
      },
    });
    scope.route({
      method: 'GET',
      url: EVENTS_PATH,
      // A plain request: 400 with an Error body (`openapi.yaml`: not 426, which has no code).
      handler: async () => {
        throw new ApiError('invalid_input', 'Open this address as a WebSocket.');
      },
      wsHandler: (socket) => hub.accept(socket),
    });
  });
}
