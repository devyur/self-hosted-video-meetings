import http from 'node:http';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { WebSocket as WsClient } from 'ws';
import { DEFAULT_ERROR_MESSAGES, NO_ROUTE_MESSAGE } from './errors.js';
import { authTokenOf, DEFAULT_SOCKET_TIMINGS, MAX_SOCKET_MESSAGE_BYTES, STOP_CLOSE_WAIT_MS, type SocketTimings } from './events.js';
import { startServer, type RunningServer, type StartOptions } from './server.js';
import { SESSION_GRACE_MS, SOCKET_AUTH_TIMEOUT_MS, SOCKET_PING_TIMEOUT_MS } from './shared/rules.js';
import type { CreateRoomInput, StoredRoom } from './store/index.js';
import { send, type FullResponse } from './test/net.js';

// ASCII temp folder names only; every socket is closed and every server stopped (closing its
// database) before the folder is removed: see the tests paragraph in backend/README.md.
let tempRoot: string;
beforeAll(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), 'meetings-events-test-'));
});
afterAll(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

let dirCount = 0;
function newDataDir(): string {
  dirCount += 1;
  return path.join(tempRoot, `data-${dirCount}`);
}

const running: RunningServer[] = [];
const clients: Array<{ terminate(): void }> = [];
afterEach(async () => {
  for (const client of clients.splice(0)) client.terminate();
  await Promise.all(running.splice(0).map((server) => server.stop()));
});

/** Short timings so the suite runs in milliseconds; each test overrides what it checks. */
const TEST_TIMINGS: SocketTimings = { authTimeoutMs: 300, pingTimeoutMs: 10_000, graceMs: 10_000, maxBufferedBytes: 1024 * 1024 };

interface TestStart extends StartOptions {
  dataDir?: string;
  timings?: Partial<SocketTimings>;
}

async function start(options: TestStart = {}) {
  const { dataDir = newDataDir(), timings, ...startOptions } = options;
  const server = await startServer(
    { participantPort: 0, hostPort: 0, dataDir },
    { socketTimings: { ...TEST_TIMINGS, ...timings }, ...startOptions },
  );
  running.push(server);
  return server;
}

function createRoom(server: RunningServer, input: Partial<CreateRoomInput> = {}): Promise<StoredRoom> {
  return server.store.rooms.create({ name: 'Book club', type: 'persistent', maxParticipants: 4, password: null, ...input });
}

interface Joined {
  sessionToken: string;
  selfId: string;
}

async function join(server: RunningServer, room: StoredRoom, displayName = 'Alex'): Promise<Joined> {
  const response = await joinRequest(server, room, displayName);
  expect(response.status, response.body).toBe(201);
  const body = JSON.parse(response.body) as { sessionToken: string; session: { selfId: string } };
  return { sessionToken: body.sessionToken, selfId: body.session.selfId };
}

function joinRequest(server: RunningServer, room: StoredRoom, displayName: string) {
  return send(server.participant.port, {
    method: 'POST',
    path: `/api/rooms/${room.joinToken}/join`,
    body: JSON.stringify({ displayName, micOn: true, camOn: true }),
    contentType: 'application/json',
  });
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

function getSession(server: RunningServer, token: string) {
  return send(server.participant.port, { method: 'GET', path: '/api/session', headers: bearer(token) });
}

function patchMe(server: RunningServer, token: string | undefined, body: unknown) {
  return send(server.participant.port, {
    method: 'PATCH',
    path: '/api/session/me',
    body: JSON.stringify(body),
    contentType: 'application/json',
    headers: token === undefined ? {} : bearer(token),
  });
}

function leave(server: RunningServer, token: string | undefined) {
  return send(server.participant.port, {
    method: 'DELETE',
    path: '/api/session',
    headers: token === undefined ? {} : bearer(token),
  });
}

function errorOf(response: FullResponse) {
  const body = JSON.parse(response.body) as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(['code', 'message']);
  return { status: response.status, code: body.code, message: body.message };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Message = Record<string, unknown> & { type: string };
interface Closed {
  code: number;
}

/**
 * A simulated client on Node's built-in WebSocket: records every message and the close.
 * `auth()` sends the auth message and waits for `ready`.
 */
class Client {
  readonly messages: Message[] = [];
  readonly opened: Promise<void>;
  readonly closed: Promise<Closed>;
  private readonly ws: WebSocket;
  private listeners: Array<() => void> = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', () => reject(new Error('the socket failed to open')));
    });
    this.opened.catch(() => undefined);
    this.closed = new Promise((resolve) => this.ws.addEventListener('close', (event) => resolve({ code: event.code })));
    this.ws.addEventListener('message', (event) => {
      this.messages.push(JSON.parse(String(event.data)) as Message);
      for (const listener of this.listeners) listener();
    });
  }

  send(data: unknown) {
    this.ws.send(typeof data === 'string' || data instanceof Uint8Array ? data : JSON.stringify(data));
  }

  /** Waits until `count` messages have arrived, or fails after `timeoutMs`. */
  async waitFor(count: number, timeoutMs = 2000): Promise<Message[]> {
    const deadline = Date.now() + timeoutMs;
    while (this.messages.length < count) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`expected ${count} messages, got ${JSON.stringify(this.messages)}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, left);
        function done() {
          clearTimeout(timer);
          resolve();
        }
        this.listeners.push(done);
      });
      this.listeners = [];
    }
    return this.messages;
  }

  async auth(token: string) {
    await this.opened;
    const before = this.messages.length;
    this.send({ type: 'auth', token });
    await this.waitFor(before + 1);
    expect(this.messages[before]).toEqual({ type: 'ready' });
  }

  types() {
    return this.messages.map((message) => message.type);
  }

  close() {
    this.ws.close();
  }

  terminate() {
    this.ws.close();
  }
}

function eventsUrl(port: number, query = '') {
  return `ws://127.0.0.1:${port}/api/session/events${query}`;
}

function connect(server: RunningServer, query = ''): Client {
  const client = new Client(eventsUrl(server.participant.port, query));
  clients.push(client);
  return client;
}

/** Joins and opens an authenticated socket. */
async function joinConnected(server: RunningServer, room: StoredRoom, name: string) {
  const joined = await join(server, room, name);
  const client = connect(server);
  await client.auth(joined.sessionToken);
  return { ...joined, client };
}

/** Resolves with the close code, or fails if the socket is still open after `timeoutMs`. */
async function closeCode(client: Client, timeoutMs = 2000): Promise<number> {
  const result = await Promise.race([client.closed, sleep(timeoutMs).then(() => undefined)]);
  if (!result) throw new Error('the socket is still open');
  return result.code;
}

/** Whether the socket is still open after `ms`. */
async function stillOpen(client: Client, ms = 100): Promise<boolean> {
  return (await Promise.race([client.closed.then(() => false), sleep(ms).then(() => true)])) as boolean;
}

/** Counts calls to the store's setEmptySince, still doing the write. */
function countEmptySinceWrites(server: RunningServer): { calls: Array<[string, number | null]> } {
  const original = server.store.rooms.setEmptySince.bind(server.store.rooms);
  const counter = { calls: [] as Array<[string, number | null]> };
  server.store.rooms.setEmptySince = (id, ms) => {
    counter.calls.push([id, ms]);
    return original(id, ms);
  };
  return counter;
}

type UpgradeResult = { switched: true } | { switched: false; status?: number; body?: string; error?: string };

/**
 * A raw WebSocket upgrade request; reports whether the server switched protocols (101) or
 * answered with plain HTTP, or dropped the connection.
 */
function tryUpgrade(port: number, rawPath: string, method = 'GET'): Promise<UpgradeResult> {
  return new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: rawPath,
      agent: false,
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      },
    });
    req.on('upgrade', (_res, socket) => {
      socket.destroy();
      resolve({ switched: true });
    });
    req.on('response', (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ switched: false, status: res.statusCode, body }));
      res.on('error', () => resolve({ switched: false, status: res.statusCode, body }));
    });
    req.on('error', (error: NodeJS.ErrnoException) => resolve({ switched: false, error: error.code ?? error.message }));
    req.end();
  });
}

const NO_ROUTE_BODY = JSON.stringify({ code: 'not_found', message: NO_ROUTE_MESSAGE });

describe('timings', () => {
  it('default to the shared rules', () => {
    expect(DEFAULT_SOCKET_TIMINGS).toEqual({
      authTimeoutMs: SOCKET_AUTH_TIMEOUT_MS,
      pingTimeoutMs: SOCKET_PING_TIMEOUT_MS,
      graceMs: SESSION_GRACE_MS,
      maxBufferedBytes: 1024 * 1024,
    });
  });
});

describe('handshake', () => {
  it('switches protocols, and answers a valid auth with ready before anything else', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const client = connect(server);
    await client.opened;
    expect(client.messages).toEqual([]);
    client.send({ type: 'auth', token: alex.sessionToken });
    await client.waitFor(1);
    expect(client.messages).toEqual([{ type: 'ready' }]);
    expect(await stillOpen(client)).toBe(true);
  });

  it('never reads the token from the URL or a header: without auth the socket closes 4001', async () => {
    const server = await start({ timings: { authTimeoutMs: 100 } });
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');

    const inQuery = connect(server, `?token=${encodeURIComponent(alex.sessionToken)}`);
    const withHeader = new WsClient(eventsUrl(server.participant.port), { headers: bearer(alex.sessionToken) });
    clients.push(withHeader);
    const headerMessages: unknown[] = [];
    withHeader.on('message', (data) => headerMessages.push(String(data)));
    const headerClosed = new Promise<number>((resolve) => withHeader.on('close', (code) => resolve(code)));

    expect(await closeCode(inQuery)).toBe(4001);
    expect(inQuery.messages).toEqual([]);
    expect(await headerClosed).toBe(4001);
    expect(headerMessages).toEqual([]);
  });

  it('closes 4001 when no message arrives within the auth timeout', async () => {
    const server = await start({ timings: { authTimeoutMs: 100 } });
    const client = connect(server);
    await client.opened;
    const began = Date.now();
    expect(await closeCode(client)).toBe(4001);
    expect(Date.now() - began).toBeGreaterThanOrEqual(80);
    expect(client.messages).toEqual([]);
  });

  it('closes 4001, sending nothing, for every first message that is not exactly a valid auth', async () => {
    const server = await start({ timings: { graceMs: 100 } });
    const room = await createRoom(server, { maxParticipants: 8 });
    const alex = await joinConnected(server, room, 'Alex'); // connected, so its grace period doesn't end it
    const token = alex.sessionToken;
    // Another person with an open socket, who must hear nothing about any of these.
    const watcher = await joinConnected(server, room, 'Watcher');

    const left = await join(server, room, 'Left');
    expect((await leave(server, left.sessionToken)).status).toBe(204);
    const timedOut = await join(server, room, 'Timed out');
    await sleep(250); // its grace period (100 ms) runs out without a socket
    expect((await getSession(server, timedOut.sessionToken)).status).toBe(401);
    // The watcher's socket was opened before Left and Timed out joined, so it heard them come and go.
    watcher.client.messages.length = 0;

    const flipCase = (t: string) => {
      const i = [...t].findIndex((c) => c.toLowerCase() !== c.toUpperCase());
      const c = t[i];
      return t.slice(0, i) + (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()) + t.slice(i + 1);
    };
    const changeOne = (t: string) => t.slice(0, -1) + (t.at(-1) === 'A' ? 'B' : 'A');

    const firstMessages: Array<[string, unknown]> = [
      ['not JSON', 'hello'],
      ['a binary frame', new TextEncoder().encode(JSON.stringify({ type: 'auth', token }))],
      ['a JSON array', JSON.stringify([{ type: 'auth', token }])],
      ['a JSON string', JSON.stringify(token)],
      ['JSON null', 'null'],
      ['type ping', { type: 'ping' }],
      ['type ping with the token', { type: 'ping', token }],
      ['another type', { type: 'media-offer', sdp: 'x' }],
      ['no type', { token }],
      ['no token', { type: 'auth' }],
      ['a number token', { type: 'auth', token: 42 }],
      ['a null token', { type: 'auth', token: null }],
      ['an extra field', { type: 'auth', token, name: 'Alex' }],
      ['a __proto__ field', `{"type":"auth","token":${JSON.stringify(token)},"__proto__":{}}`],
      ['an empty token', { type: 'auth', token: '' }],
      ['an unknown token', { type: 'auth', token: 'x'.repeat(43) }],
      ['a token altered by one character', { type: 'auth', token: changeOne(token) }],
      ['a case-flipped token', { type: 'auth', token: flipCase(token) }],
      ['a token padded with spaces', { type: 'auth', token: ` ${token} ` }],
      ['a token with Bearer', { type: 'auth', token: `Bearer ${token}` }],
      ['a token that has left', { type: 'auth', token: left.sessionToken }],
      ['a token that timed out', { type: 'auth', token: timedOut.sessionToken }],
    ];
    for (const [label, message] of firstMessages) {
      const client = connect(server);
      await client.opened;
      client.send(message);
      expect(await closeCode(client), label).toBe(4001);
      expect(client.messages, label).toEqual([]);
    }
    expect(watcher.client.messages).toEqual([]);
    // Alex's token still works afterwards: none of these touched the session.
    const client = connect(server);
    await client.auth(token);
  });

  it('closes 4001 for a token from before a restart', async () => {
    const dataDir = newDataDir();
    const first = await start({ dataDir });
    const room = await createRoom(first);
    const alex = await join(first, room, 'Alex');
    await first.stop();
    running.splice(running.indexOf(first), 1);

    const second = await start({ dataDir });
    const client = connect(second);
    await client.opened;
    client.send({ type: 'auth', token: alex.sessionToken });
    expect(await closeCode(client)).toBe(4001);
    expect(client.messages).toEqual([]);
  });

  it('closes 4004 when the token\'s room was deleted from the store, even while the registry lists the person', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    expect(server.store.rooms.delete(room.id)).toBe(true);
    expect(server.participants.findBySessionToken(alex.sessionToken)).toBeDefined();
    const client = connect(server);
    await client.opened;
    client.send({ type: 'auth', token: alex.sessionToken });
    expect(await closeCode(client)).toBe(4004);
    expect(client.messages).toEqual([]);
  });

  it('answers a plain GET with 400 invalid_input, and other methods with the unknown-route 404', async () => {
    const server = await start();
    const plain = await send(server.participant.port, { method: 'GET', path: '/api/session/events' });
    expect(errorOf(plain)).toEqual({ status: 400, code: 'invalid_input', message: 'Open this address as a WebSocket.' });
    // An Upgrade header alone, without Connection: upgrade, is not an upgrade either.
    const headerOnly = await send(server.participant.port, { method: 'GET', path: '/api/session/events', headers: { upgrade: 'websocket' } });
    expect(headerOnly.status).toBe(400);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await send(server.participant.port, { method, path: '/api/session/events' });
      expect(response.status, method).toBe(404);
      expect(response.body, method).toBe(NO_ROUTE_BODY);
    }
  });

  it('never switches on the host port, nor for any other path or method on either port', async () => {
    const server = await start();
    const room = await createRoom(server);
    expect(await tryUpgrade(server.host.port, '/api/session/events')).toMatchObject({ switched: false });
    const plainOnHost = await send(server.host.port, { method: 'GET', path: '/api/session/events' });
    expect(plainOnHost.status).toBe(404);
    expect(plainOnHost.body).toBe(NO_ROUTE_BODY);

    for (const [port, rawPath, method] of [
      [server.participant.port, '/api/health', 'GET'],
      [server.participant.port, '/api/session', 'GET'],
      [server.participant.port, `/api/rooms/${room.joinToken}`, 'GET'],
      [server.participant.port, '/api/session/events/more', 'GET'],
      [server.participant.port, '/api/session/event', 'GET'],
      [server.participant.port, '/nothing-here', 'GET'],
      [server.participant.port, '/api/session/events', 'POST'],
      [server.host.port, '/api/host/health', 'GET'],
      [server.host.port, '/nothing-here', 'GET'],
    ] as const) {
      const result = await tryUpgrade(port, rawPath, method);
      expect(result.switched, `${method} ${rawPath}`).toBe(false);
      if (port === server.participant.port && !result.switched) {
        expect(result.status, `${method} ${rawPath}`).toBe(404);
        expect(result.body, `${method} ${rawPath}`).toBe(NO_ROUTE_BODY);
      }
    }
    // The real path still switches.
    expect(await tryUpgrade(server.participant.port, '/api/session/events')).toEqual({ switched: true });
    expect(await tryUpgrade(server.participant.port, '/api/session/events?token=abc')).toEqual({ switched: true });
  });

  it('never switches an upgrade that arrives while the server is stopping', async () => {
    const server = await start();
    // A client that has stopped reading never answers the 1001 close, so the stop waits
    // for it (STOP_CLOSE_WAIT_MS) and the upgrade below arrives in that window.
    const stuck = new WsClient(eventsUrl(server.participant.port));
    clients.push(stuck);
    await new Promise((resolve) => stuck.once('open', resolve));
    (stuck as unknown as { _socket: { pause(): void } })._socket.pause();

    const stopped = server.stop();
    await sleep(50);
    const result = await tryUpgrade(server.participant.port, '/api/session/events');
    await stopped;
    expect(result.switched).toBe(false);
    if (!result.switched && result.status !== undefined) {
      expect(result.status).toBe(503);
      expect(JSON.parse(result.body!)).toMatchObject({ code: 'server_unavailable' });
    }
  });
});

describe('heartbeat and client messages', () => {
  it('answers each ping with one pong, in order', async () => {
    const server = await start();
    const room = await createRoom(server);
    const { client } = await joinConnected(server, room, 'Alex');
    for (let i = 0; i < 5; i += 1) client.send({ type: 'ping' });
    await client.waitFor(6);
    await sleep(50);
    expect(client.types()).toEqual(['ready', 'pong', 'pong', 'pong', 'pong', 'pong']);
  });

  it('closes 4008 when no ping arrives in time, counted from ready and reset by each ping', async () => {
    const server = await start({ timings: { pingTimeoutMs: 200 } });
    const room = await createRoom(server);

    const silent = await joinConnected(server, room, 'Silent');
    const began = Date.now();
    expect(await closeCode(silent.client)).toBe(4008);
    expect(Date.now() - began).toBeGreaterThanOrEqual(150);

    const pinging = await joinConnected(server, room, 'Pinging');
    for (let i = 0; i < 6; i += 1) {
      await sleep(100);
      pinging.client.send({ type: 'ping' });
    }
    expect(await stillOpen(pinging.client, 50)).toBe(true);
    expect(await closeCode(pinging.client)).toBe(4008); // once the pings stop
  });

  it('does not reset the ping timer for other messages', async () => {
    const server = await start({ timings: { pingTimeoutMs: 200 } });
    const room = await createRoom(server);
    const { client } = await joinConnected(server, room, 'Alex');
    const began = Date.now();
    const timer = setInterval(() => client.send({ type: 'media-preference', participantId: 'x', video: 'low' }), 40);
    try {
      expect(await closeCode(client)).toBe(4008);
    } finally {
      clearInterval(timer);
    }
    expect(Date.now() - began).toBeLessThan(400);
  });

  it('accepts and ignores media-offer, media-answer, media-candidate and media-preference', async () => {
    const server = await start();
    const room = await createRoom(server);
    const { client } = await joinConnected(server, room, 'Alex');
    client.send({ type: 'media-offer', sdp: 'v=0' });
    client.send({ type: 'media-answer', sdp: 'v=0' });
    client.send({ type: 'media-candidate', candidate: null });
    client.send({ type: 'media-preference', participantId: 'someone', video: 'off' });
    client.send({ type: 'ping' });
    await client.waitFor(2);
    expect(await stillOpen(client)).toBe(true);
    expect(client.types()).toEqual(['ready', 'pong']);
  });

  it('closes 1008 for a malformed message after ready', async () => {
    const server = await start();
    const room = await createRoom(server);
    const cases: Array<[string, unknown]> = [
      ['not JSON', '{nope'],
      ['a JSON array', '[]'],
      ['a JSON number', '1'],
      ['JSON null', 'null'],
      ['no type', { sdp: 'x' }],
      ['a number type', { type: 1 }],
      ['an unknown type', { type: 'chat-message', text: 'hi' }],
      ['a server-only type', { type: 'pong' }],
      ['a binary frame', new TextEncoder().encode(JSON.stringify({ type: 'ping' }))],
    ];
    for (const [label, message] of cases) {
      const { client, sessionToken } = await joinConnected(server, room, 'Alex');
      client.send(message);
      expect(await closeCode(client), label).toBe(1008);
      expect(client.types(), label).toEqual(['ready']);
      await leave(server, sessionToken); // so the room doesn't fill up
    }
    // A second auth, even with the same valid token.
    const alex = await join(server, room, 'Alex');
    const client = connect(server);
    await client.auth(alex.sessionToken);
    client.send({ type: 'auth', token: alex.sessionToken });
    expect(await closeCode(client)).toBe(1008);
  });

  it('closes 1009 for a message over 256 KiB, and accepts a 64 KiB SDP', async () => {
    const server = await start();
    const room = await createRoom(server);
    const { client } = await joinConnected(server, room, 'Alex');
    client.send({ type: 'media-offer', sdp: 'a'.repeat(65_536) });
    client.send({ type: 'ping' });
    await client.waitFor(2);
    client.send(JSON.stringify({ type: 'media-offer', sdp: 'a'.repeat(MAX_SOCKET_MESSAGE_BYTES) }));
    expect(await closeCode(client)).toBe(1009);
  });

  it('logs nothing a client sent: neither the token in the URL nor the one in auth', async () => {
    const lines: string[] = [];
    const server = await start({ logError: (line) => lines.push(line) });
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const bob = await join(server, room, 'Bob');
    // A socket handler fails unexpectedly: the store read during auth throws.
    const getById = server.store.rooms.getById.bind(server.store.rooms);
    server.store.rooms.getById = () => {
      throw new Error('the database is on fire');
    };
    const client = connect(server, `?token=${encodeURIComponent(bob.sessionToken)}`);
    await client.opened;
    client.send({ type: 'auth', token: alex.sessionToken });
    await client.closed;
    server.store.rooms.getById = getById;

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).toContain('the database is on fire');
    for (const line of lines) {
      expect(line).not.toContain(alex.sessionToken);
      expect(line).not.toContain(bob.sessionToken);
      expect(line).not.toContain(encodeURIComponent(bob.sessionToken));
      expect(line).not.toContain('?token');
    }
  });
});

describe('events', () => {
  it('Robin joins, renames, turns the mic off and leaves: Alex hears each, in order', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await joinConnected(server, room, 'Alex');
    const robin = await joinConnected(server, room, 'Robin');

    expect((await patchMe(server, robin.sessionToken, { displayName: '  Robin H  ' })).status).toBe(204);
    expect((await patchMe(server, robin.sessionToken, { micOn: false })).status).toBe(204);
    expect((await leave(server, robin.sessionToken)).status).toBe(204);

    const events = await alex.client.waitFor(5);
    expect(alex.client.types()).toEqual(['ready', 'participant-joined', 'participant-updated', 'participant-updated', 'participant-left']);
    const robinAsAlexSees = { id: robin.selfId, displayName: 'Robin', micOn: true, camOn: true, isSelf: false };
    expect(events[1]).toEqual({ type: 'participant-joined', participant: robinAsAlexSees });
    expect(events[2]).toEqual({ type: 'participant-updated', participant: { ...robinAsAlexSees, displayName: 'Robin H' } });
    expect(events[3]).toEqual({ type: 'participant-updated', participant: { ...robinAsAlexSees, displayName: 'Robin H', micOn: false } });
    expect(events[4]).toEqual({ type: 'participant-left', participantId: robin.selfId });

    // Robin got their own updates (isSelf true), never their own join, and their socket closed 4001.
    expect(robin.client.types()).toEqual(['ready', 'participant-updated', 'participant-updated']);
    expect(robin.client.messages[1]).toMatchObject({ participant: { id: robin.selfId, isSelf: true, displayName: 'Robin H' } });
    expect(await closeCode(robin.client)).toBe(4001);
  });

  it('sends participant-joined, the same shape as the snapshot, to everyone else and not the joiner', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await joinConnected(server, room, 'Alex');
    const bea = await joinConnected(server, room, 'Bea');
    const robin = await joinConnected(server, room, 'Robin');
    await sleep(50);
    const snapshot = JSON.parse((await getSession(server, alex.sessionToken)).body) as { participants: unknown[] };
    expect(alex.client.messages.at(-1)).toEqual({ type: 'participant-joined', participant: snapshot.participants[2] });
    expect(bea.client.types()).toEqual(['ready', 'participant-joined']);
    expect(robin.client.types()).toEqual(['ready']);
  });

  it('sends nothing to a socket that has not received ready', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const client = connect(server);
    await client.opened;
    await join(server, room, 'Robin');
    await sleep(50);
    expect(client.messages).toEqual([]);
    // No replay: the client catches up with GET /api/session.
    await client.auth(alex.sessionToken);
    await sleep(50);
    expect(client.types()).toEqual(['ready']);
  });

  it('sends participant-updated for a PATCH that sets the same values, and nothing for a refused one', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await joinConnected(server, room, 'Alex');
    const robin = await joinConnected(server, room, 'Robin');
    await alex.client.waitFor(2);

    expect((await patchMe(server, robin.sessionToken, { micOn: true })).status).toBe(204);
    await alex.client.waitFor(3);
    expect(alex.client.messages[2]).toMatchObject({ type: 'participant-updated', participant: { id: robin.selfId, micOn: true } });

    expect((await patchMe(server, undefined, { micOn: false })).status).toBe(401);
    expect((await patchMe(server, 'nope', { micOn: false })).status).toBe(401);
    expect((await patchMe(server, robin.sessionToken, { displayName: '   ' })).status).toBe(400);
    expect((await patchMe(server, robin.sessionToken, { displayName: 'x'.repeat(61), micOn: false })).status).toBe(400);
    expect((await patchMe(server, robin.sessionToken, { volume: 3 })).status).toBe(400);
    await sleep(50);
    expect(alex.client.messages).toHaveLength(3);
    expect(robin.client.messages).toHaveLength(2); // ready and its own update
  });

  it('sends nothing for a DELETE with a missing, unknown or ended token', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await joinConnected(server, room, 'Alex');
    const gone = await join(server, room, 'Gone');
    expect((await leave(server, gone.sessionToken)).status).toBe(204);
    await alex.client.waitFor(3);
    for (const token of [undefined, 'nope', gone.sessionToken]) {
      expect((await leave(server, token)).status).toBe(204);
    }
    await sleep(50);
    expect(alex.client.types()).toEqual(['ready', 'participant-joined', 'participant-left']);
  });

  it('keeps rooms apart', async () => {
    const server = await start();
    const sunday = await createRoom(server, { name: 'Sunday' });
    const monday = await createRoom(server, { name: 'Monday' });
    const alex = await joinConnected(server, sunday, 'Alex');
    const mo = await joinConnected(server, monday, 'Mo');
    const robin = await joinConnected(server, sunday, 'Robin');
    const max = await joinConnected(server, monday, 'Max');
    await patchMe(server, robin.sessionToken, { camOn: false });
    await patchMe(server, max.sessionToken, { camOn: false });
    await leave(server, robin.sessionToken);
    await leave(server, max.sessionToken);
    await alex.client.waitFor(4);
    await mo.client.waitFor(4);
    await sleep(50);
    for (const message of alex.client.messages.slice(1)) {
      expect(JSON.stringify(message)).toContain(robin.selfId);
      expect(JSON.stringify(message)).not.toContain(max.selfId);
    }
    for (const message of mo.client.messages.slice(1)) {
      expect(JSON.stringify(message)).toContain(max.selfId);
      expect(JSON.stringify(message)).not.toContain(robin.selfId);
    }
    expect(alex.client.messages).toHaveLength(4);
    expect(mo.client.messages).toHaveLength(4);
  });
});

describe('one removal path for leaving and the grace period', () => {
  it('a DELETE after the grace timer has fired answers 204 and writes nothing', async () => {
    const server = await start({ timings: { graceMs: 100 } });
    const room = await createRoom(server);
    const writes = countEmptySinceWrites(server);
    const robin = await join(server, room, 'Robin');
    writes.calls.length = 0; // the join's own write (emptySince cleared)
    await sleep(250);
    expect(writes.calls).toEqual([[room.id, expect.any(Number)]]);
    expect((await leave(server, robin.sessionToken)).status).toBe(204);
    expect(writes.calls).toHaveLength(1);
  });

  it('a DELETE while the grace timer is pending cancels it: one participant-left, one emptySince write', async () => {
    const server = await start({ timings: { graceMs: 150 } });
    const room = await createRoom(server);
    const alex = await joinConnected(server, room, 'Alex');
    const robin = await join(server, room, 'Robin'); // never opens a socket: grace pending
    expect((await leave(server, robin.sessionToken)).status).toBe(204);
    await sleep(300);
    expect(alex.client.types()).toEqual(['ready', 'participant-joined', 'participant-left']);

    const writes = countEmptySinceWrites(server);
    const solo = await createRoom(server, { name: 'Solo' });
    const sam = await join(server, solo, 'Sam');
    writes.calls.length = 0;
    expect((await leave(server, sam.sessionToken)).status).toBe(204);
    await sleep(300);
    expect(writes.calls).toEqual([[solo.id, expect.any(Number)]]);
  });

  it('if the emptySince write fails during a leave: 500, nothing sent, the person stays with a working token and socket', async () => {
    const lines: string[] = [];
    const server = await start({ logError: (line) => lines.push(line) });
    const room = await createRoom(server);
    const robin = await joinConnected(server, room, 'Robin');
    const original = server.store.rooms.setEmptySince.bind(server.store.rooms);
    server.store.rooms.setEmptySince = () => {
      throw new Error('disk full');
    };
    expect((await leave(server, robin.sessionToken)).status).toBe(500);
    server.store.rooms.setEmptySince = original;

    expect(await stillOpen(robin.client)).toBe(true);
    robin.client.send({ type: 'ping' });
    await robin.client.waitFor(2);
    expect(robin.client.types()).toEqual(['ready', 'pong']);
    expect((await getSession(server, robin.sessionToken)).status).toBe(200);
    for (const line of lines) expect(line).not.toContain(robin.sessionToken);
    // A retry leaves.
    expect((await leave(server, robin.sessionToken)).status).toBe(204);
    expect(await closeCode(robin.client)).toBe(4001);
  });

  it('if the emptySince write fails when the grace period ends: logged without the token, and tried again', async () => {
    const lines: string[] = [];
    const server = await start({ logError: (line) => lines.push(line), timings: { graceMs: 100 } });
    const room = await createRoom(server);
    const original = server.store.rooms.setEmptySince.bind(server.store.rooms);
    const robin = await join(server, room, 'Robin');
    server.store.rooms.setEmptySince = () => {
      throw new Error('disk full');
    };
    await sleep(170);
    expect(lines.some((line) => line.includes('disk full'))).toBe(true);
    for (const line of lines) expect(line).not.toContain(robin.sessionToken);
    expect((await getSession(server, robin.sessionToken)).status).toBe(200); // still in the room

    server.store.rooms.setEmptySince = original;
    await sleep(250);
    expect((await getSession(server, robin.sessionToken)).status).toBe(401);
    expect(server.store.rooms.getById(room.id)?.emptySince).not.toBeNull();
  });

  it('closes the leaver\'s socket with 4001 after DELETE /api/session', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await joinConnected(server, room, 'Alex');
    expect((await leave(server, alex.sessionToken)).status).toBe(204);
    expect(await closeCode(alex.client)).toBe(4001);
    expect(alex.client.types()).toEqual(['ready']);
  });
});

describe('grace period', () => {
  it('ends a session that joins and never opens a socket', async () => {
    const server = await start({ timings: { graceMs: 150 } });
    const room = await createRoom(server);
    const writes = countEmptySinceWrites(server);
    const ghost = await join(server, room, 'Ghost');
    writes.calls.length = 0;
    await sleep(80);
    expect((await getSession(server, ghost.sessionToken)).status).toBe(200);
    await sleep(200);
    expect(errorOf(await getSession(server, ghost.sessionToken))).toEqual({
      status: 401,
      code: 'not_in_room',
      message: DEFAULT_ERROR_MESSAGES.not_in_room,
    });
    expect((await patchMe(server, ghost.sessionToken, { micOn: false })).status).toBe(401);
    expect(writes.calls).toEqual([[room.id, expect.any(Number)]]);
    expect(server.participants.count(room.id)).toBe(0);
  });

  it('starts when the socket closes for any reason, and ends the session with participant-left', async () => {
    const server = await start({ timings: { graceMs: 150, pingTimeoutMs: 400 } });
    const room = await createRoom(server, { maxParticipants: 8 });
    const alex = await joinConnected(server, room, 'Alex');
    const keepAlive = setInterval(() => alex.client.send({ type: 'ping' }), 100);
    onTestFinished(() => clearInterval(keepAlive));

    const closedByClient = await joinConnected(server, room, 'Closes');
    closedByClient.client.close();
    const malformed = await joinConnected(server, room, 'Malformed');
    malformed.client.send('not json');
    const tooBig = await joinConnected(server, room, 'Too big');
    tooBig.client.send('x'.repeat(MAX_SOCKET_MESSAGE_BYTES + 1));
    const dropped = await joinConnected(server, room, 'Dropped'); // 4008 after 400 ms

    expect(await closeCode(malformed.client)).toBe(1008);
    expect(await closeCode(tooBig.client)).toBe(1009);
    expect(await closeCode(dropped.client)).toBe(4008);
    await sleep(300);
    for (const person of [closedByClient, malformed, tooBig, dropped]) {
      expect((await getSession(server, person.sessionToken)).status, person.selfId).toBe(401);
    }
    expect(await stillOpen(alex.client, 10)).toBe(true);
    const left = alex.client.messages.filter((m) => m.type === 'participant-left').map((m) => m.participantId);
    expect(left.sort()).toEqual([closedByClient.selfId, malformed.selfId, tooBig.selfId, dropped.selfId].sort());
  });

  it('reconnecting inside the grace period: ready, the timer is cancelled, nobody hears anything', async () => {
    const server = await start({ timings: { graceMs: 200 } });
    const room = await createRoom(server);
    const alex = await joinConnected(server, room, 'Alex');
    const robin = await joinConnected(server, room, 'Robin');
    await alex.client.waitFor(2);
    robin.client.close();
    await robin.client.closed;
    await sleep(100);
    const again = connect(server);
    await again.auth(robin.sessionToken);
    await sleep(300); // past the original grace period
    expect((await getSession(server, robin.sessionToken)).status).toBe(200);
    expect(alex.client.types()).toEqual(['ready', 'participant-joined']);
    expect(again.types()).toEqual(['ready']);
  });

  it('reconnecting after the grace period: auth closes 4001, GET and PATCH give 401', async () => {
    const server = await start({ timings: { graceMs: 100 } });
    const room = await createRoom(server);
    const robin = await joinConnected(server, room, 'Robin');
    robin.client.close();
    await robin.client.closed;
    await sleep(200);
    const again = connect(server);
    await again.opened;
    again.send({ type: 'auth', token: robin.sessionToken });
    expect(await closeCode(again)).toBe(4001);
    expect((await getSession(server, robin.sessionToken)).status).toBe(401);
    expect((await patchMe(server, robin.sessionToken, { camOn: false })).status).toBe(401);
  });

  it('keeps the person in the room meanwhile: counted, in snapshots, a full room stays full, and they can PATCH', async () => {
    const server = await start({ timings: { graceMs: 1000 } });
    const room = await createRoom(server, { maxParticipants: 2 });
    const alex = await joinConnected(server, room, 'Alex');
    const robin = await join(server, room, 'Robin'); // no socket: in the grace period

    const preview = JSON.parse((await send(server.participant.port, { method: 'GET', path: `/api/rooms/${room.joinToken}` })).body);
    expect(preview.participantCount).toBe(2);
    expect((await joinRequest(server, room, 'Third')).status).toBe(409);
    const snapshot = JSON.parse((await getSession(server, alex.sessionToken)).body) as { participants: Array<{ id: string }> };
    expect(snapshot.participants.map((p) => p.id)).toContain(robin.selfId);

    expect((await patchMe(server, robin.sessionToken, { displayName: 'Robin H' })).status).toBe(204);
    await alex.client.waitFor(3);
    expect(alex.client.messages[2]).toMatchObject({ type: 'participant-updated', participant: { id: robin.selfId, displayName: 'Robin H' } });
    expect((await leave(server, robin.sessionToken)).status).toBe(204);
    await alex.client.waitFor(4);
    expect(alex.client.messages[3]).toEqual({ type: 'participant-left', participantId: robin.selfId });
  });

  it('two sockets for one session: the older closes 4009, the newer gets ready and the events, no grace timer', async () => {
    const server = await start({ timings: { graceMs: 150 } });
    const room = await createRoom(server);
    const alex = await joinConnected(server, room, 'Alex');
    const robin = await joinConnected(server, room, 'Robin');
    await alex.client.waitFor(2);

    const newer = connect(server);
    await newer.auth(robin.sessionToken);
    expect(await closeCode(robin.client)).toBe(4009);
    await sleep(300); // past the grace period: the session never lost its socket
    expect((await getSession(server, robin.sessionToken)).status).toBe(200);
    expect(alex.client.types()).toEqual(['ready', 'participant-joined']);

    await patchMe(server, alex.sessionToken, { micOn: false });
    await newer.waitFor(2);
    expect(newer.messages[1]).toMatchObject({ type: 'participant-updated', participant: { id: alex.selfId } });
    expect(robin.client.types()).toEqual(['ready']);
  });
});

/** A masked text frame, as a client sends it (the mask is all zeros, which leaves the bytes as they are). */
function clientFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length > 125) throw new Error('short frames only');
  return Buffer.concat([Buffer.from([0x81, 0x80 | payload.length, 0, 0, 0, 0]), payload]);
}

/**
 * A WebSocket client on a bare TCP socket that authenticates, then stops reading: everything
 * the server sends from then on piles up in the network buffers and the server's own.
 */
async function nonReadingClient(port: number, token: string): Promise<net.Socket> {
  const socket = net.connect({ host: '127.0.0.1', port });
  socket.on('error', () => undefined); // reset by the server when it drops us
  await new Promise((resolve) => socket.once('connect', resolve));
  let received = '';
  const until = (text: string) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (!received.includes(text)) return;
        socket.off('data', onData);
        resolve();
      };
      const onData = (chunk: Buffer) => {
        received += chunk.toString('latin1');
        check();
      };
      socket.on('data', onData);
      check();
    });
  socket.write(
    'GET /api/session/events HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
      'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
  );
  await until('\r\n\r\n');
  expect(received).toMatch(/^HTTP\/1\.1 101/);
  socket.write(clientFrame(JSON.stringify({ type: 'auth', token })));
  await until('{"type":"ready"}');
  socket.pause();
  return socket;
}

describe('slow clients', () => {
  it('drops a socket whose unsent data is over the limit; the others keep receiving, and the grace timer starts', async () => {
    const server = await start({ timings: { maxBufferedBytes: 64 * 1024, graceMs: 100 } });
    const room = await createRoom(server);
    const alex = await joinConnected(server, room, 'Alex');
    const slow = await join(server, room, 'Slow');
    await alex.client.waitFor(2);

    const socket = await nonReadingClient(server.participant.port, slow.sessionToken);
    clients.push({ terminate: () => socket.destroy() });
    // Far more pongs than the network buffers hold (a few MB on Windows loopback).
    const pings = Buffer.concat(Array.from({ length: 20_000 }, () => clientFrame('{"type":"ping"}')));
    let ended = false;
    for (let round = 0; round < 40 && !ended; round += 1) {
      socket.write(pings);
      await sleep(30);
      // Dropping the socket starts the grace timer (100 ms), which then ends the session.
      ended = (await getSession(server, slow.sessionToken)).status === 401;
    }
    for (let i = 0; i < 20 && !ended; i += 1) {
      await sleep(50);
      ended = (await getSession(server, slow.sessionToken)).status === 401;
    }
    expect(ended).toBe(true);

    // Alex kept receiving: the join, then the slow client's leave when its grace ran out.
    await alex.client.waitFor(3);
    expect(alex.client.messages[2]).toEqual({ type: 'participant-left', participantId: slow.selfId });
    expect(await stillOpen(alex.client)).toBe(true);
  });
});

describe('server stop', () => {
  it('closes every socket with 1001, sends no participant-left, cancels every timer, and logs nothing', async () => {
    const lines: string[] = [];
    const server = await start({ logError: (line) => lines.push(line), timings: { graceMs: 200, pingTimeoutMs: 300, authTimeoutMs: 300 } });
    const room = await createRoom(server);
    const alex = await joinConnected(server, room, 'Alex');
    const bea = await joinConnected(server, room, 'Bea');
    await join(server, room, 'Pending'); // a grace timer pending
    const unauthenticated = connect(server);
    await unauthenticated.opened;
    // A client that never answers the close handshake.
    const stuck = new WsClient(eventsUrl(server.participant.port));
    clients.push(stuck);
    await new Promise((resolve) => stuck.once('open', resolve));
    stuck.send(JSON.stringify({ type: 'auth', token: (await join(server, room, 'Stuck')).sessionToken }));
    await new Promise<void>((resolve) => stuck.once('message', () => resolve()));
    (stuck as unknown as { _socket: { pause(): void } })._socket.pause();
    await alex.client.waitFor(4);
    const before = alex.client.messages.length;

    const began = Date.now();
    await server.stop();
    expect(Date.now() - began).toBeLessThan(STOP_CLOSE_WAIT_MS + 700);

    expect(await closeCode(alex.client)).toBe(1001);
    expect(await closeCode(bea.client)).toBe(1001);
    expect(await closeCode(unauthenticated)).toBe(1001);
    expect(alex.client.messages).toHaveLength(before);
    expect(alex.client.types()).not.toContain('participant-left');
    expect(bea.client.types()).not.toContain('participant-left');
    // Past every timer: nothing fires against the closed store.
    await sleep(500);
    expect(lines).toEqual([]);
  });
});

describe('closeRoom', () => {
  it('closes the sockets of one room with the code given, and no others', async () => {
    const server = await start();
    const sunday = await createRoom(server, { name: 'Sunday' });
    const monday = await createRoom(server, { name: 'Monday' });
    const alex = await joinConnected(server, sunday, 'Alex');
    const robin = await joinConnected(server, sunday, 'Robin');
    const mo = await joinConnected(server, monday, 'Mo');
    server.events.closeRoom(sunday.id, 4004);
    expect(await closeCode(alex.client)).toBe(4004);
    expect(await closeCode(robin.client)).toBe(4004);
    expect(await stillOpen(mo.client)).toBe(true);
  });
});

describe('authTokenOf', () => {
  const buf = (text: string) => Buffer.from(text, 'utf8');
  it('takes exactly {type: "auth", token: <string>}, as sent', () => {
    expect(authTokenOf(buf('{"type":"auth","token":" a b "}'), false)).toBe(' a b ');
    expect(authTokenOf(buf('{"token":"t","type":"auth"}'), false)).toBe('t');
    expect(authTokenOf(buf('{"type":"auth","token":"t"}'), true)).toBeUndefined();
    expect(authTokenOf(buf('{"type":"auth","__proto__":{"token":"t"}}'), false)).toBeUndefined();
    expect(authTokenOf(buf('{"type":"AUTH","token":"t"}'), false)).toBeUndefined();
  });
});
