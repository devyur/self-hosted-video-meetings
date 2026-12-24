import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_ERROR_MESSAGES, NO_ROUTE_MESSAGE } from './errors.js';
import { startServer, type RunningServer, type StartOptions } from './server.js';
import type { CreateRoomInput, StoredRoom } from './store/index.js';
import { parseRawResponse, rawExchange, send, type FullResponse } from './test/net.js';

// ASCII temp folder names only, and every server is stopped (closing its database) before
// the folder is removed: see the tests paragraph in backend/README.md.
let tempRoot: string;
beforeAll(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), 'meetings-session-test-'));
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
afterEach(async () => {
  await Promise.all(running.splice(0).map((server) => server.stop()));
});

async function start(options: StartOptions & { dataDir?: string } = {}) {
  const { dataDir = newDataDir(), ...startOptions } = options;
  const server = await startServer({ participantPort: 0, hostPort: 0, dataDir }, startOptions);
  running.push(server);
  return server;
}

function createRoom(server: RunningServer, input: Partial<CreateRoomInput> = {}): Promise<StoredRoom> {
  return server.store.rooms.create({ name: 'Book club', type: 'persistent', maxParticipants: 4, password: null, ...input });
}

interface Joined {
  sessionToken: string;
  selfId: string;
  session: Record<string, unknown>;
}

async function join(server: RunningServer, room: StoredRoom, displayName = 'Alex', extra: Record<string, unknown> = {}): Promise<Joined> {
  const response = await send(server.participant.port, {
    method: 'POST',
    path: `/api/rooms/${room.joinToken}/join`,
    body: JSON.stringify({ displayName, micOn: true, camOn: true, ...extra }),
    contentType: 'application/json',
  });
  expect(response.status, response.body).toBe(201);
  const body = JSON.parse(response.body) as { sessionToken: string; session: Record<string, unknown> & { selfId: string } };
  return { sessionToken: body.sessionToken, selfId: body.session.selfId, session: body.session };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

interface CallOptions {
  headers?: Record<string, string>;
  port?: number;
  path?: string;
}

function getSession(server: RunningServer, headers: Record<string, string> | undefined, options: CallOptions = {}) {
  return send(options.port ?? server.participant.port, { method: 'GET', path: options.path ?? '/api/session', headers });
}

function patchMe(server: RunningServer, headers: Record<string, string> | undefined, body: unknown, options: CallOptions = {}) {
  return send(options.port ?? server.participant.port, {
    method: 'PATCH',
    path: options.path ?? '/api/session/me',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    contentType: 'application/json',
    headers,
  });
}

function leave(server: RunningServer, headers: Record<string, string> | undefined, options: CallOptions = {}) {
  return send(options.port ?? server.participant.port, { method: 'DELETE', path: options.path ?? '/api/session', headers });
}

function errorOf(response: FullResponse) {
  expect(response.contentType).toMatch(/^application\/json/);
  const body = JSON.parse(response.body) as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(['code', 'message']);
  return { status: response.status, code: body.code, message: body.message };
}

type Snapshot = {
  roomId: string;
  selfId: string;
  participants: Array<{ id: string; displayName: string; micOn: boolean; camOn: boolean; isSelf: boolean }>;
  storage: { usedBytes: number; limitBytes: number };
  maxFileBytes: number;
} & Record<string, unknown>;

async function snapshotOf(server: RunningServer, token: string): Promise<Snapshot> {
  const response = await getSession(server, bearer(token));
  expect(response.status, response.body).toBe(200);
  return JSON.parse(response.body) as Snapshot;
}

function expectNoContent(response: FullResponse) {
  expect(response.status, response.body).toBe(204);
  expect(response.body).toBe('');
}

const NOT_IN_ROOM = { status: 401, code: 'not_in_room', message: DEFAULT_ERROR_MESSAGES.not_in_room };
const NO_ROUTE = { status: 404, code: 'not_found', message: NO_ROUTE_MESSAGE };
const invalid = (message: string) => ({ status: 400, code: 'invalid_input', message });

/** The same token with its first letter's case flipped, or one character changed. */
function flipCase(token: string): string {
  const index = [...token].findIndex((c) => c.toLowerCase() !== c.toUpperCase());
  const c = token[index];
  const flipped = c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase();
  return token.slice(0, index) + flipped + token.slice(index + 1);
}
function changeOne(token: string): string {
  const last = token.at(-1)!;
  return token.slice(0, -1) + (last === 'A' ? 'B' : 'A');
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

describe('session authorisation', () => {
  it('reads the token from Authorization: Bearer, with the scheme in any case', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room);
    for (const scheme of ['Bearer', 'bearer', 'BEARER', 'bEaReR']) {
      const response = await getSession(server, { authorization: `${scheme} ${alex.sessionToken}` });
      expect(response.status, scheme).toBe(200);
      expectNoContent(await patchMe(server, { authorization: `${scheme} ${alex.sessionToken}` }, { micOn: false }));
    }
  });

  it('GET and PATCH give 401 not_in_room for every kind of missing or wrong token, never repeating it', async () => {
    const dataDir = newDataDir();
    const before = await start({ dataDir });
    const oldRoom = await createRoom(before);
    const preRestart = await join(before, oldRoom, 'Old');
    await before.stop();

    const server = await start({ dataDir });
    const room = await createRoom(server);
    const alex = await join(server, room);
    const left = await join(server, room, 'Sam');
    expectNoContent(await leave(server, bearer(left.sessionToken)));
    const token = alex.sessionToken;

    const cases: Array<[string, Record<string, string> | undefined, string?]> = [
      ['no Authorization header', undefined],
      ['an empty header', { authorization: '' }],
      ['Bearer with no token', { authorization: 'Bearer' }],
      ['Bearer and spaces', { authorization: 'Bearer   ' }],
      ['another scheme', { authorization: `Basic ${token}` }],
      ['the token without a scheme', { authorization: token }],
      ['extra words after the token', { authorization: `Bearer ${token} extra` }],
      ['two tokens', { authorization: `Bearer ${token} ${token}` }],
      ['an unknown token', bearer('UnknownSessionToken1234567890abcdefghijklmn')],
      ['one character changed', bearer(changeOne(token))],
      ['case flipped', bearer(flipCase(token))],
      ['a token that has left', bearer(left.sessionToken)],
      ['a token from before a restart', bearer(preRestart.sessionToken)],
      ['the participant id', bearer(alex.selfId)],
      ['the token only in the query string', undefined, `?token=${encodeURIComponent(token)}`],
      ['the token in the query string as access_token', undefined, `?access_token=${encodeURIComponent(token)}`],
    ];
    for (const [label, headers, query = ''] of cases) {
      const got = await getSession(server, headers, { path: `/api/session${query}` });
      expect(errorOf(got), `GET: ${label}`).toEqual(NOT_IN_ROOM);
      expect(got.body).not.toContain(token);
      expect(got.headers.authorization).toBeUndefined();
      const patched = await patchMe(server, headers, { micOn: false }, { path: `/api/session/me${query}` });
      expect(errorOf(patched), `PATCH: ${label}`).toEqual(NOT_IN_ROOM);
      expect(patched.body).not.toContain(token);
      expect(patched.headers.authorization).toBeUndefined();
    }
    // Nothing was changed by the refused PATCHes.
    expect(server.participants.findBySessionToken(token)?.participant.micOn).toBe(true);
  });

  it('PATCH checks the token before the body: 401, not 400, for a bad body without a token', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room);
    for (const body of ['{"micOn":"yes"}', 'not json', '{}', '[]', '{"isSelf":true}']) {
      expect(errorOf(await patchMe(server, undefined, body)), body).toEqual(NOT_IN_ROOM);
      expect(errorOf(await patchMe(server, bearer(changeOne(alex.sessionToken)), body)), body).toEqual(NOT_IN_ROOM);
    }
    // Also with a body that isn't sent as JSON.
    const plain = await send(server.participant.port, {
      method: 'PATCH',
      path: '/api/session/me',
      body: 'micOn=false',
      contentType: 'text/plain',
    });
    expect(errorOf(plain)).toEqual(NOT_IN_ROOM);
  });

  it('a token whose room was deleted from the store gives 401 on GET and PATCH', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room);
    expect(server.store.rooms.delete(room.id)).toBe(true);
    // The registry still lists the person; the deleted room ends the session anyway.
    expect(server.participants.findBySessionToken(alex.sessionToken)).toBeDefined();
    expect(errorOf(await getSession(server, bearer(alex.sessionToken)))).toEqual(NOT_IN_ROOM);
    expect(errorOf(await patchMe(server, bearer(alex.sessionToken), { micOn: false }))).toEqual(NOT_IN_ROOM);
    expect(server.participants.findBySessionToken(alex.sessionToken)?.participant.micOn).toBe(true);
  });

  it('never logs the token: an unexpected failure during leave logs method, route pattern and error only', async () => {
    const logged: string[] = [];
    const server = await start({ logError: (line) => logged.push(line) });
    const room = await createRoom(server);
    const alex = await join(server, room);
    server.store.rooms.setEmptySince = () => {
      throw new Error('database is locked');
    };
    const response = await leave(server, bearer(alex.sessionToken));
    expect(errorOf(response)).toEqual({
      status: 500,
      code: 'server_unavailable',
      message: "Something went wrong on the host's server. Try again.",
    });
    expect(response.body).not.toContain(alex.sessionToken);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/^Unexpected error in DELETE \/api\/session: Error: database is locked/);
    expect(logged[0]).not.toContain(alex.sessionToken);
    expect(logged[0]).not.toMatch(/bearer/i);
    expect(logged[0]).not.toMatch(/[A-Za-z0-9_-]{43}/);
  });

  it('none of the routes exist on the host port', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room);
    const port = server.host.port;
    expect(errorOf(await getSession(server, bearer(alex.sessionToken), { port }))).toEqual(NO_ROUTE);
    expect(errorOf(await patchMe(server, bearer(alex.sessionToken), { micOn: false }, { port }))).toEqual(NO_ROUTE);
    expect(errorOf(await leave(server, bearer(alex.sessionToken), { port }))).toEqual(NO_ROUTE);
    // Nothing happened to the session.
    expect(server.participants.findBySessionToken(alex.sessionToken)?.participant.micOn).toBe(true);
  });

  it('other methods on the session paths are the unknown-route 404', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room);
    const port = server.participant.port;
    const headers = bearer(alex.sessionToken);
    const cases: Array<[string, string]> = [
      ['POST', '/api/session'],
      ['PUT', '/api/session'],
      ['PATCH', '/api/session'],
      ['PUT', '/api/session/me'],
      ['GET', '/api/session/me'],
      ['DELETE', '/api/session/me'],
      ['POST', '/api/session/me'],
    ];
    for (const [method, url] of cases) {
      // Node's client sends a GET or DELETE body without a length, so those go without one.
      const withBody = method === 'GET' || method === 'DELETE' ? {} : { body: '{}', contentType: 'application/json' };
      const response = await send(port, { method, path: url, headers, ...withBody });
      expect(errorOf(response), `${method} ${url}`).toEqual(NO_ROUTE);
    }
    expect(server.participants.count(room.id)).toBe(1);
  });
});

describe('GET /api/session', () => {
  it('returns the SessionSnapshot with every required field, as JSON, with Cache-Control: no-store', async () => {
    const server = await start();
    const room = await createRoom(server, { name: 'Friday catch-up', type: 'temporary', maxParticipants: 6, password: 'friday' });
    const alex = await join(server, room, 'Alex', { password: 'friday' });

    const response = await getSession(server, { ...bearer(alex.sessionToken), host: 'my-pc.example-tailnet.ts.net', 'x-forwarded-proto': 'https' });
    expect(response.status).toBe(200);
    expect(response.contentType).toMatch(/^application\/json/);
    expect(response.headers['cache-control']).toBe('no-store');
    const snapshot = JSON.parse(response.body);
    expect(snapshot).toEqual({
      roomId: room.id,
      roomName: 'Friday catch-up',
      roomType: 'temporary',
      hasPassword: true,
      maxParticipants: 6,
      joinUrl: `https://my-pc.example-tailnet.ts.net/r/${room.joinToken}`,
      selfId: alex.selfId,
      participants: [{ id: alex.selfId, displayName: 'Alex', micOn: true, camOn: true, isSelf: true }],
      activeSpeakerId: null,
      messages: [],
      files: [],
      storage: { usedBytes: 0, limitBytes: 500 * 1024 * 1024 },
      maxFileBytes: 50 * 1024 * 1024,
      connection: { state: 'connected', quality: 'good', latencyMs: null, packetLossPct: null },
    });
    expect(response.body).not.toContain(alex.sessionToken);
  });

  it('is the same snapshot as the join response, for the same request', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room);
    const host = { host: `127.0.0.1:${server.participant.port}` };
    const response = await getSession(server, { ...bearer(alex.sessionToken), ...host });
    expect(JSON.parse(response.body)).toEqual(alex.session);
  });

  it('uses the room and the settings as they are now in the store', async () => {
    const server = await start();
    const room = await createRoom(server, { maxParticipants: 4 });
    const alex = await join(server, room);
    server.store.updateSettings({ ...server.store.getSettings(), roomStorageBytes: 300 * 1024 * 1024, maxFileBytes: 20 * 1024 * 1024 });

    const snapshot = await snapshotOf(server, alex.sessionToken);
    expect(snapshot.storage).toEqual({ usedBytes: 0, limitBytes: 300 * 1024 * 1024 });
    expect(snapshot.maxFileBytes).toBe(20 * 1024 * 1024);
  });

  it('lists everyone in join order, isSelf only on the caller, and follows renames, media changes and leaves', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const robin = await join(server, room, 'Robin');
    const sam = await join(server, room, 'Sam');

    expectNoContent(await patchMe(server, bearer(robin.sessionToken), { displayName: 'Robin B', micOn: false }));
    const seenByAlex = await snapshotOf(server, alex.sessionToken);
    expect(seenByAlex.selfId).toBe(alex.selfId);
    expect(seenByAlex.participants).toEqual([
      { id: alex.selfId, displayName: 'Alex', micOn: true, camOn: true, isSelf: true },
      { id: robin.selfId, displayName: 'Robin B', micOn: false, camOn: true, isSelf: false },
      { id: sam.selfId, displayName: 'Sam', micOn: true, camOn: true, isSelf: false },
    ]);
    const seenByRobin = await snapshotOf(server, robin.sessionToken);
    expect(seenByRobin.participants.map((p) => p.isSelf)).toEqual([false, true, false]);

    expectNoContent(await leave(server, bearer(robin.sessionToken)));
    expect((await snapshotOf(server, alex.sessionToken)).participants.map((p) => p.displayName)).toEqual(['Alex', 'Sam']);
  });

  it('each participant sees only their own room', async () => {
    const server = await start();
    const first = await createRoom(server, { name: 'Book club' });
    const second = await createRoom(server, { name: 'Quick sync' });
    const alex = await join(server, first, 'Alex');
    const maya = await join(server, second, 'Maya');

    const forAlex = await snapshotOf(server, alex.sessionToken);
    const forMaya = await snapshotOf(server, maya.sessionToken);
    expect([forAlex.roomId, forAlex.roomName]).toEqual([first.id, 'Book club']);
    expect(forAlex.participants.map((p) => p.displayName)).toEqual(['Alex']);
    expect([forMaya.roomId, forMaya.roomName]).toEqual([second.id, 'Quick sync']);
    expect(forMaya.participants.map((p) => p.displayName)).toEqual(['Maya']);
  });
});

describe('PATCH /api/session/me', () => {
  it('changes only the fields sent and answers 204 with no body', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');

    expectNoContent(await patchMe(server, bearer(alex.sessionToken), { camOn: false }));
    const record = server.participants.findBySessionToken(alex.sessionToken)?.participant;
    expect(record).toEqual({ id: alex.selfId, displayName: 'Alex', micOn: true, camOn: false });
    const self = (await snapshotOf(server, alex.sessionToken)).participants[0];
    expect(self).toMatchObject({ displayName: 'Alex', micOn: true, camOn: false });

    expectNoContent(await patchMe(server, bearer(alex.sessionToken), { micOn: false }));
    expectNoContent(await patchMe(server, bearer(alex.sessionToken), { displayName: 'Alexandra' }));
    expect(server.participants.findBySessionToken(alex.sessionToken)?.participant).toEqual({
      id: alex.selfId,
      displayName: 'Alexandra',
      micOn: false,
      camOn: false,
    });
    expectNoContent(await patchMe(server, bearer(alex.sessionToken), { displayName: 'Alex', micOn: true, camOn: true }));
    expect(server.participants.findBySessionToken(alex.sessionToken)?.participant).toEqual({
      id: alex.selfId,
      displayName: 'Alex',
      micOn: true,
      camOn: true,
    });
  });

  it('refuses shape errors with a readable 400 and changes nothing', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const cases: Array<[string, string]> = [
      ['{}', 'Send at least one of "displayName", "micOn" or "camOn".'],
      ['{"isSelf":false}', '"isSelf" isn\'t an accepted field.'],
      ['{"id":"someone-else","micOn":false}', '"id" isn\'t an accepted field.'],
      ['{"micOn":"true"}', '"micOn" must be true or false.'],
      ['{"micOn":null}', '"micOn" must be true or false.'],
      ['{"camOn":1}', '"camOn" must be true or false.'],
      ['{"displayName":5}', '"displayName" must be text.'],
      ['{"displayName":null,"micOn":false}', '"displayName" must be text.'],
      ['[]', 'The request body must be a JSON object.'],
      ['[{"micOn":false}]', 'The request body must be a JSON object.'],
      ['not json', "The request body isn't valid JSON."],
    ];
    for (const [body, message] of cases) {
      expect(errorOf(await patchMe(server, bearer(alex.sessionToken), body)), body).toEqual(invalid(message));
    }
    // No body at all.
    const empty = await send(server.participant.port, { method: 'PATCH', path: '/api/session/me', headers: bearer(alex.sessionToken) });
    expect(errorOf(empty).status).toBe(400);
    expect(server.participants.findBySessionToken(alex.sessionToken)?.participant).toEqual({
      id: alex.selfId,
      displayName: 'Alex',
      micOn: true,
      camOn: true,
    });
  });

  it('checks the name with checkDisplayName and stores it trimmed; a bad name changes nothing at all', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const blank = invalid('Enter a name so others know who you are.');
    expect(errorOf(await patchMe(server, bearer(alex.sessionToken), { displayName: '' }))).toEqual(blank);
    expect(errorOf(await patchMe(server, bearer(alex.sessionToken), { displayName: '    ' }))).toEqual(blank);
    expect(errorOf(await patchMe(server, bearer(alex.sessionToken), { displayName: '   ', micOn: false }))).toEqual(blank);
    const long = errorOf(await patchMe(server, bearer(alex.sessionToken), { displayName: 'x'.repeat(61), camOn: false }));
    expect(long).toEqual(invalid('Names can be up to 60 characters.'));
    expect(server.participants.findBySessionToken(alex.sessionToken)?.participant).toEqual({
      id: alex.selfId,
      displayName: 'Alex',
      micOn: true,
      camOn: true,
    });

    expectNoContent(await patchMe(server, bearer(alex.sessionToken), { displayName: `  ${'y'.repeat(60)}  ` }));
    expect(server.participants.findBySessionToken(alex.sessionToken)?.participant.displayName).toBe('y'.repeat(60));
    expectNoContent(await patchMe(server, bearer(alex.sessionToken), { displayName: '  Alex B  ' }));
    expect((await snapshotOf(server, alex.sessionToken)).participants[0].displayName).toBe('Alex B');
  });

  it("renaming to someone else's name or one's own current name succeeds", async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const sam = await join(server, room, 'Sam');
    expectNoContent(await patchMe(server, bearer(sam.sessionToken), { displayName: 'Alex' }));
    expectNoContent(await patchMe(server, bearer(alex.sessionToken), { displayName: 'Alex' }));
    expect((await snapshotOf(server, alex.sessionToken)).participants.map((p) => p.displayName)).toEqual(['Alex', 'Alex']);
  });

  it('a change shows in the others’ GET /api/session, and join order stays', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const sam = await join(server, room, 'Sam');
    expectNoContent(await patchMe(server, bearer(alex.sessionToken), { displayName: 'Zed', camOn: false }));
    const seenBySam = await snapshotOf(server, sam.sessionToken);
    expect(seenBySam.participants).toEqual([
      { id: alex.selfId, displayName: 'Zed', micOn: true, camOn: false, isSelf: false },
      { id: sam.selfId, displayName: 'Sam', micOn: true, camOn: true, isSelf: true },
    ]);
  });
});

describe('DELETE /api/session', () => {
  it('answers 204, removes the person and ends the token', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const sam = await join(server, room, 'Sam');
    const preview = async () =>
      JSON.parse((await send(server.participant.port, { method: 'GET', path: `/api/rooms/${room.joinToken}` })).body).participantCount;
    expect(await preview()).toBe(2);

    expectNoContent(await leave(server, bearer(alex.sessionToken)));
    expect(server.participants.findBySessionToken(alex.sessionToken)).toBeUndefined();
    expect(errorOf(await getSession(server, bearer(alex.sessionToken)))).toEqual(NOT_IN_ROOM);
    expect(errorOf(await patchMe(server, bearer(alex.sessionToken), { micOn: false }))).toEqual(NOT_IN_ROOM);
    expect(await preview()).toBe(1);
    // Sam's token still works.
    expect((await snapshotOf(server, sam.sessionToken)).participants.map((p) => p.displayName)).toEqual(['Sam']);
  });

  it('answers 204 and leaves whatever Content-Type or body the request carries (the body is never read)', async () => {
    const server = await start();
    const room = await createRoom(server);
    const port = server.participant.port;
    await join(server, room, 'Stays');
    const cases: Array<[string, string[], string]> = [
      ['JSON content type, no body', ['Content-Type: application/json'], ''],
      ['JSON content type, Content-Length: 0', ['Content-Type: application/json', 'Content-Length: 0'], ''],
      ['text/plain, Content-Length: 0', ['Content-Type: text/plain', 'Content-Length: 0'], ''],
      ['JSON content type, body not json', ['Content-Type: application/json', 'Content-Length: 8'], 'not json'],
      ['JSON content type, a JSON body', ['Content-Type: application/json', 'Content-Length: 2'], '{}'],
      ['a non-UTF-8 charset', ['Content-Type: application/json; charset=utf-16', 'Content-Length: 2'], '{}'],
      ['an unknown content type', ['Content-Type: application/x-whatever', 'Content-Length: 3'], 'abc'],
      ['chunked, not json', ['Content-Type: application/json', 'Transfer-Encoding: chunked'], '3\r\nabc\r\n0\r\n\r\n'],
    ];
    for (const [label, headers, body] of cases) {
      const person = await join(server, room, 'Leaver');
      const request = [
        'DELETE /api/session HTTP/1.1',
        'Host: 127.0.0.1',
        'Connection: close',
        `Authorization: Bearer ${person.sessionToken}`,
        ...headers,
      ].join('\r\n');
      const response = parseRawResponse(await rawExchange(port, `${request}\r\n\r\n${body}`));
      expect(response.status, label).toBe(204);
      expect(response.body, label).toBe('');
      expect(server.participants.findBySessionToken(person.sessionToken), label).toBeUndefined();
      expect(server.participants.count(room.id), label).toBe(1);
    }

    // fetch, as the frontend (and its page-close keepalive call) would send it.
    for (const body of [undefined, '{}', 'not json']) {
      const person = await join(server, room, 'Leaver');
      const response = await fetch(`http://127.0.0.1:${port}/api/session`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${person.sessionToken}`, 'content-type': 'application/json' },
        body,
        keepalive: true,
      });
      expect(response.status, String(body)).toBe(204);
      expect(await response.text()).toBe('');
      expect(server.participants.findBySessionToken(person.sessionToken), String(body)).toBeUndefined();
    }
    expect(server.participants.count(room.id)).toBe(1);

    // A bad body with no or a wrong token is a 204 too, and changes nothing.
    const response = await fetch(`http://127.0.0.1:${port}/api/session`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    });
    expect(response.status).toBe(204);
    expect(server.participants.count(room.id)).toBe(1);
  });

  it('frees the seat: a full room takes a new join, and the leaver joining again gets a new token and id', async () => {
    const server = await start();
    const room = await createRoom(server, { maxParticipants: 2 });
    const alex = await join(server, room, 'Alex');
    await join(server, room, 'Sam');
    const refused = await send(server.participant.port, {
      method: 'POST',
      path: `/api/rooms/${room.joinToken}/join`,
      body: JSON.stringify({ displayName: 'Robin', micOn: true, camOn: true }),
      contentType: 'application/json',
    });
    expect(refused.status).toBe(409);

    expectNoContent(await leave(server, bearer(alex.sessionToken)));
    const again = await join(server, room, 'Alex');
    expect(again.sessionToken).not.toBe(alex.sessionToken);
    expect(again.selfId).not.toBe(alex.selfId);
    expect(errorOf(await getSession(server, bearer(alex.sessionToken)))).toEqual(NOT_IN_ROOM);
    expect((await snapshotOf(server, again.sessionToken)).participants.map((p) => p.displayName)).toEqual(['Sam', 'Alex']);
  });

  it('answers 204 and changes nothing for a repeated leave and for missing, malformed, unknown or pre-restart tokens', async () => {
    const dataDir = newDataDir();
    const before = await start({ dataDir });
    const oldRoom = await createRoom(before);
    const preRestart = await join(before, oldRoom, 'Old');
    await before.stop();

    const server = await start({ dataDir, now: () => 7_000 });
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const sam = await join(server, room, 'Sam');
    expectNoContent(await leave(server, bearer(sam.sessionToken)));
    const writes = countEmptySinceWrites(server);

    const cases: Array<[string, Record<string, string> | undefined, string?]> = [
      ['leaving again', bearer(sam.sessionToken)],
      ['no Authorization header', undefined],
      ['an empty header', { authorization: '' }],
      ['Bearer with no token', { authorization: 'Bearer' }],
      ['another scheme', { authorization: `Basic ${alex.sessionToken}` }],
      ['extra words', { authorization: `Bearer ${alex.sessionToken} extra` }],
      ['an unknown token', bearer('UnknownSessionToken1234567890abcdefghijklmn')],
      ['one character changed', bearer(changeOne(alex.sessionToken))],
      ['case flipped', bearer(flipCase(alex.sessionToken))],
      ['a pre-restart token', bearer(preRestart.sessionToken)],
      ['the token in the query string', undefined, `?token=${encodeURIComponent(alex.sessionToken)}`],
    ];
    for (const [label, headers, query = ''] of cases) {
      const response = await leave(server, headers, { path: `/api/session${query}` });
      expect(response.status, label).toBe(204);
      expect(response.body, label).toBe('');
    }
    expect(writes.calls).toEqual([]);
    expect(server.participants.count(room.id)).toBe(1);
    expect(server.participants.count(oldRoom.id)).toBe(0);
    expect(server.participants.findBySessionToken(alex.sessionToken)).toBeDefined();
    expect(server.store.rooms.getById(room.id)?.emptySince).toBeNull();
  });

  it("sets the room's emptySince to the server's clock when the last person leaves, not before", async () => {
    let clock = 1_000;
    const server = await start({ now: () => clock });
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const sam = await join(server, room, 'Sam');
    expect(server.store.rooms.getById(room.id)?.emptySince).toBeNull();

    clock = 2_000;
    expectNoContent(await leave(server, bearer(sam.sessionToken)));
    expect(server.store.rooms.getById(room.id)?.emptySince).toBeNull();

    clock = 3_000;
    expectNoContent(await leave(server, bearer(alex.sessionToken)));
    expect(server.store.rooms.getById(room.id)?.emptySince).toBe(3_000);
    expect(server.participants.count(room.id)).toBe(0);
    expect(server.participants.list(room.id)).toEqual([]);

    // Someone joins again: null again (the join clears it, #6).
    clock = 4_000;
    await join(server, room, 'Robin');
    expect(server.store.rooms.getById(room.id)?.emptySince).toBeNull();
  });

  it('if the store write fails: 500, the person is still in the room with a working token, and a retry can leave', async () => {
    const logged: string[] = [];
    const server = await start({ now: () => 9_000, logError: (line) => logged.push(line) });
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const original = server.store.rooms.setEmptySince.bind(server.store.rooms);
    server.store.rooms.setEmptySince = () => {
      throw new Error('database is locked');
    };

    expect(errorOf(await leave(server, bearer(alex.sessionToken)))).toMatchObject({ status: 500, code: 'server_unavailable' });
    expect(server.participants.count(room.id)).toBe(1);
    expect((await snapshotOf(server, alex.sessionToken)).selfId).toBe(alex.selfId);

    server.store.rooms.setEmptySince = original;
    expectNoContent(await leave(server, bearer(alex.sessionToken)));
    expect(server.participants.count(room.id)).toBe(0);
    expect(server.store.rooms.getById(room.id)?.emptySince).toBe(9_000);
  });

  it('two leaves with the same token at once both get 204; one person leaves and emptySince is written once', async () => {
    const server = await start({ now: () => 5_000 });
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const writes = countEmptySinceWrites(server);

    const [first, second] = await Promise.all([leave(server, bearer(alex.sessionToken)), leave(server, bearer(alex.sessionToken))]);
    expectNoContent(first);
    expectNoContent(second);
    expect(server.participants.count(room.id)).toBe(0);
    expect(writes.calls).toEqual([[room.id, 5_000]]);
  });

  it('two people leaving at once: the count drops by two and only the last one marks the room empty', async () => {
    const server = await start({ now: () => 6_000 });
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const sam = await join(server, room, 'Sam');
    const writes = countEmptySinceWrites(server);
    const responses = await Promise.all([leave(server, bearer(alex.sessionToken)), leave(server, bearer(sam.sessionToken))]);
    responses.forEach(expectNoContent);
    expect(server.participants.count(room.id)).toBe(0);
    expect(writes.calls).toEqual([[room.id, 6_000]]);
  });

  it('a leave whose room was deleted from the store gives 204 and removes the person', async () => {
    const server = await start();
    const room = await createRoom(server);
    const alex = await join(server, room, 'Alex');
    const sam = await join(server, room, 'Sam');
    const writes = countEmptySinceWrites(server);
    server.store.rooms.delete(room.id);

    expectNoContent(await leave(server, bearer(sam.sessionToken)));
    expectNoContent(await leave(server, bearer(alex.sessionToken)));
    expect(server.participants.findBySessionToken(alex.sessionToken)).toBeUndefined();
    expect(server.participants.findBySessionToken(sam.sessionToken)).toBeUndefined();
    expect(server.participants.count(room.id)).toBe(0);
    // The last leave tried to mark the room empty; the store said it wasn't there, which is fine.
    expect(writes.calls).toHaveLength(1);
  });
});
