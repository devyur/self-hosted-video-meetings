import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_ERROR_MESSAGES } from './errors.js';
import { joinTokenParams, mediaConfig } from './rooms.js';
import { startServer, type RunningServer, type StartOptions } from './server.js';
import type { CreateRoomInput, StoredRoom } from './store/index.js';
import { send, type FullResponse } from './test/net.js';

// ASCII temp folder names only (non-ASCII paths are covered by the store tests), and every
// server is stopped before the folder is removed: on Windows, removing a folder whose
// database is still open can crash the test worker instead of failing the test.
let tempRoot: string;
beforeAll(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), 'meetings-rooms-test-'));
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

function getPreview(server: RunningServer, token: string, port = server.participant.port) {
  return send(port, { method: 'GET', path: `/api/rooms/${token}` });
}

interface JoinOptions {
  headers?: Record<string, string>;
  port?: number;
}

function postJoin(server: RunningServer, token: string, body: unknown, options: JoinOptions = {}) {
  return send(options.port ?? server.participant.port, {
    method: 'POST',
    path: `/api/rooms/${token}/join`,
    body: typeof body === 'string' ? body : JSON.stringify(body),
    contentType: 'application/json',
    headers: options.headers,
  });
}

function person(displayName = 'Alex', extra: Record<string, unknown> = {}) {
  return { displayName, micOn: true, camOn: false, ...extra };
}

function errorOf(response: FullResponse) {
  expect(response.contentType).toMatch(/^application\/json/);
  const body = JSON.parse(response.body) as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(['code', 'message']);
  return { status: response.status, code: body.code, message: body.message };
}

/** The parsed body of a successful join, after checking its status and headers. */
function joined(response: FullResponse) {
  expect(response.status, response.body).toBe(201);
  return JSON.parse(response.body) as {
    sessionToken: string;
    session: Record<string, unknown> & {
      selfId: string;
      joinUrl: string;
      participants: Array<{ id: string; displayName: string; micOn: boolean; camOn: boolean; isSelf: boolean }>;
    };
    media: unknown;
  };
}

const NOT_FOUND = { status: 404, code: 'not_found', message: DEFAULT_ERROR_MESSAGES.not_found };
const WRONG_PASSWORD = { status: 403, code: 'wrong_password', message: "That password doesn't match." };
const BLANK_NAME = { status: 400, code: 'invalid_input', message: 'Enter a name so others know who you are.' };
const fullMessage = (name: string, max: number) => `${name} allows ${max} people and all of them are in the call.`;

describe('GET /api/rooms/{joinToken}: the preview', () => {
  it('returns exactly roomId, name, type, participantCount, maxParticipants and passwordRequired', async () => {
    const server = await start();
    const open = await createRoom(server, { name: 'Book club', maxParticipants: 6 });
    const locked = await createRoom(server, { name: 'Friday catch-up', type: 'temporary', password: 'friday' });

    const response = await getPreview(server, open.joinToken);
    expect(response.status).toBe(200);
    expect(response.contentType).toMatch(/^application\/json/);
    expect(JSON.parse(response.body)).toEqual({
      roomId: open.id,
      name: 'Book club',
      type: 'persistent',
      participantCount: 0,
      maxParticipants: 6,
      passwordRequired: false,
    });
    expect(JSON.parse((await getPreview(server, locked.joinToken)).body)).toEqual({
      roomId: locked.id,
      name: 'Friday catch-up',
      type: 'temporary',
      participantCount: 0,
      maxParticipants: 4,
      passwordRequired: true,
    });
  });

  it('counts the people in the room now, but never shows their names or ids', async () => {
    const server = await start();
    const room = await createRoom(server);
    const first = joined(await postJoin(server, room.joinToken, person('Sam')));
    joined(await postJoin(server, room.joinToken, person('Maya')));

    const response = await getPreview(server, room.joinToken);
    expect(JSON.parse(response.body).participantCount).toBe(2);
    expect(response.body).not.toContain('Sam');
    expect(response.body).not.toContain('Maya');
    expect(response.body).not.toContain(first.session.selfId);
    expect(response.body).not.toContain(first.sessionToken);
  });

  it('gives the same 404 for unknown, case-changed, malformed and over-long tokens, never repeating them', async () => {
    const server = await start();
    const room = await createRoom(server);
    const flipped = room.joinToken[0] === room.joinToken[0].toUpperCase()
      ? room.joinToken[0].toLowerCase() + room.joinToken.slice(1)
      : room.joinToken[0].toUpperCase() + room.joinToken.slice(1);
    expect(flipped).not.toBe(room.joinToken);

    const tokens = ['UnknownToken2345', flipped, 'nope', 'abc-def', 'A'.repeat(101), 'a'.repeat(64), '%C3%A9t%C3%A9Room'];
    for (const token of tokens) {
      const response = await getPreview(server, token);
      expect(errorOf(response), token).toEqual(NOT_FOUND);
      expect(response.body, token).not.toContain(token);
    }
  });

  it("checks only that the token is text: its pattern and length aren't in the route schema", () => {
    expect(joinTokenParams.properties.joinToken).toEqual({ type: 'string' });
  });
});

describe('POST /api/rooms/{joinToken}/join: a successful join', () => {
  it('returns 201 with sessionToken, session and media, as JSON that no cache keeps', async () => {
    const server = await start();
    const room = await createRoom(server);
    const response = await postJoin(server, room.joinToken, person());
    const body = joined(response);
    expect(response.contentType).toMatch(/^application\/json/);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(Object.keys(body).sort()).toEqual(['media', 'session', 'sessionToken']);
  });

  it('the snapshot has every SessionSnapshot field, with the settings read at join time', async () => {
    const server = await start();
    const room = await createRoom(server, { name: 'Friday catch-up', type: 'temporary', maxParticipants: 5, password: 'friday' });
    const settings = { ...server.store.getSettings(), maxFileBytes: 7 * 1024 * 1024, roomStorageBytes: 70 * 1024 * 1024 };
    server.store.updateSettings(settings);

    const body = joined(await postJoin(server, room.joinToken, person('Alex', { password: 'friday' })));
    expect(body.session).toEqual({
      roomId: room.id,
      roomName: 'Friday catch-up',
      roomType: 'temporary',
      hasPassword: true,
      maxParticipants: 5,
      joinUrl: `http://127.0.0.1:${server.participant.port}/r/${room.joinToken}`,
      selfId: body.session.selfId,
      participants: [{ id: body.session.selfId, displayName: 'Alex', micOn: true, camOn: false, isSelf: true }],
      activeSpeakerId: null,
      messages: [],
      files: [],
      storage: { usedBytes: 0, limitBytes: 70 * 1024 * 1024 },
      maxFileBytes: 7 * 1024 * 1024,
      connection: { state: 'connected', quality: 'good', latencyMs: null, packetLossPct: null },
    });
    expect(body.session.selfId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('lists everyone in join order with the caller last, and only the caller is isSelf', async () => {
    const server = await start();
    const room = await createRoom(server);
    const first = joined(await postJoin(server, room.joinToken, { displayName: 'Sam', micOn: false, camOn: true }));
    const second = joined(await postJoin(server, room.joinToken, { displayName: 'Robin', micOn: true, camOn: false }));

    expect(second.session.participants).toEqual([
      { id: first.session.selfId, displayName: 'Sam', micOn: false, camOn: true, isSelf: false },
      { id: second.session.selfId, displayName: 'Robin', micOn: true, camOn: false, isSelf: true },
    ]);
    expect(second.session.participants.filter((p) => p.isSelf).map((p) => p.id)).toEqual([second.session.selfId]);
  });

  it('stores the name trimmed; two people may share a name and get different ids', async () => {
    const server = await start();
    const room = await createRoom(server);
    const a = joined(await postJoin(server, room.joinToken, person('  Alex  ')));
    const b = joined(await postJoin(server, room.joinToken, person('Alex')));
    expect(a.session.participants[0].displayName).toBe('Alex');
    expect(b.session.participants.map((p) => p.displayName)).toEqual(['Alex', 'Alex']);
    expect(a.session.selfId).not.toBe(b.session.selfId);
  });

  it('media is the direct Tailscale setup from one function: no ICE servers, policy all, 1500 kbps', async () => {
    const server = await start();
    const room = await createRoom(server);
    const body = joined(await postJoin(server, room.joinToken, person()));
    expect(body.media).toEqual({ iceServers: [], iceTransportPolicy: 'all', maxVideoBitrateKbps: 1500 });
    expect(body.media).toEqual(mediaConfig());
  });

  it('issues a session token of 32+ random bytes, base64url, new for every join and unrelated to the ids', async () => {
    const server = await start();
    const room = await createRoom(server, { maxParticipants: 6 });
    const bodies = [];
    for (let i = 0; i < 5; i += 1) bodies.push(joined(await postJoin(server, room.joinToken, person(`Person ${i}`))));

    const tokens = bodies.map((b) => b.sessionToken);
    expect(new Set(tokens).size).toBe(5);
    const ids = bodies.map((b) => b.session.selfId);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{43,}$/);
      expect(Buffer.from(token, 'base64url').length).toBeGreaterThanOrEqual(32);
      expect(token).not.toContain(room.joinToken);
      expect(token).not.toContain(room.id);
      for (const id of ids) expect(token).not.toContain(id);
      expect(server.participants.findBySessionToken(token)?.roomId).toBe(room.id);
    }
  });

  it('sets the room’s emptySince to null', async () => {
    const server = await start({ now: () => 1_000_000 });
    const room = await createRoom(server);
    expect(server.store.rooms.getById(room.id)?.emptySince).toBe(1_000_000);
    joined(await postJoin(server, room.joinToken, person()));
    expect(server.store.rooms.getById(room.id)?.emptySince).toBeNull();
  });
});

describe('the join link', () => {
  it('is http://<Host>/r/<token>, or https when X-Forwarded-Proto is https', async () => {
    const server = await start();
    const room = await createRoom(server, { maxParticipants: 8 });
    const local = `127.0.0.1:${server.participant.port}`;
    const cases: Array<[Record<string, string>, string]> = [
      [{}, `http://${local}/r/${room.joinToken}`],
      [{ 'x-forwarded-proto': 'https' }, `https://${local}/r/${room.joinToken}`],
      [{ 'x-forwarded-proto': 'http' }, `http://${local}/r/${room.joinToken}`],
      [{ host: 'my-pc.example-tailnet.ts.net', 'x-forwarded-proto': 'https' }, `https://my-pc.example-tailnet.ts.net/r/${room.joinToken}`],
      [{ host: 'my-pc.example-tailnet.ts.net' }, `http://my-pc.example-tailnet.ts.net/r/${room.joinToken}`],
      [{ host: 'my-pc.example-tailnet.ts.net:8443' }, `http://my-pc.example-tailnet.ts.net:8443/r/${room.joinToken}`],
    ];
    for (const [headers, expected] of cases) {
      const body = joined(await postJoin(server, room.joinToken, person(), { headers }));
      expect(body.session.joinUrl, JSON.stringify(headers)).toBe(expected);
    }
  });

  it("uses the participant port's own address when Host isn't a plain host[:port]", async () => {
    const server = await start();
    const room = await createRoom(server, { maxParticipants: 8 });
    const own = `http://127.0.0.1:${server.participant.port}/r/${room.joinToken}`;
    const hosts = ['evil.example/phish?', 'user@my-pc.example-tailnet.ts.net', 'my pc', '-bad.example', 'a.example:port', '[::1]:8443'];
    for (const host of hosts) {
      const body = joined(await postJoin(server, room.joinToken, person(), { headers: { host, 'x-forwarded-proto': 'https' } }));
      expect(body.session.joinUrl, host).toBe(own);
    }
  });
});

describe('POST /api/rooms/{joinToken}/join: input', () => {
  it('refuses a body of the wrong shape with 400 and one readable sentence', async () => {
    const server = await start();
    const room = await createRoom(server);
    const cases: Array<[string, string]> = [
      [JSON.stringify({ displayName: 'Alex', camOn: true }), 'Add "micOn".'],
      [JSON.stringify({ displayName: 'Alex', micOn: 'true', camOn: true }), '"micOn" must be true or false.'],
      [JSON.stringify(person('Alex', { password: 5 })), '"password" must be text.'],
      [JSON.stringify(person('Alex', { isSelf: true })), `"isSelf" isn't an accepted field.`],
      ['{"displayName": "Alex", ', "The request body isn't valid JSON."],
    ];
    for (const [body, message] of cases) {
      expect(errorOf(await postJoin(server, room.joinToken, body)), body).toEqual({
        status: 400,
        code: 'invalid_input',
        message,
      });
    }
    expect(server.participants.count(room.id)).toBe(0);
  });

  it('checks the name with the shared rules: blank, and over 60 characters', async () => {
    const server = await start();
    const room = await createRoom(server);
    expect(errorOf(await postJoin(server, room.joinToken, person('   ')))).toEqual(BLANK_NAME);
    expect(errorOf(await postJoin(server, room.joinToken, person('x'.repeat(61))))).toEqual({
      status: 400,
      code: 'invalid_input',
      message: 'Names can be up to 60 characters.',
    });
    joined(await postJoin(server, room.joinToken, person(` ${'x'.repeat(60)} `)));
  });

  it('gives 404 for an unknown or malformed token', async () => {
    const server = await start();
    for (const token of ['nope', 'abc-def', 'UnknownToken2345', 'A'.repeat(101)]) {
      const response = await postJoin(server, token, person());
      expect(errorOf(response), token).toEqual(NOT_FOUND);
      expect(response.body).not.toContain(token);
    }
  });
});

describe('POST /api/rooms/{joinToken}/join: passwords', () => {
  it('refuses a missing, empty or wrong password with 403, and accepts the right one', async () => {
    const server = await start();
    const room = await createRoom(server, { password: 'friday' });
    for (const extra of [{}, { password: '' }, { password: 'Friday' }, { password: ' friday' }, { password: 'friday ' }]) {
      expect(errorOf(await postJoin(server, room.joinToken, person('Alex', extra))), JSON.stringify(extra)).toEqual(
        WRONG_PASSWORD,
      );
    }
    joined(await postJoin(server, room.joinToken, person('Alex', { password: 'friday' })));
  });

  it('accepts é typed as one character or as e + combining accent', async () => {
    const server = await start();
    const room = await createRoom(server, { password: 'caf\u00e9' });
    joined(await postJoin(server, room.joinToken, person('Alex', { password: 'caf\u00e9' })));
    joined(await postJoin(server, room.joinToken, person('Robin', { password: 'cafe\u0301' })));
  });

  it('a room without a password ignores any password sent, without checking it', async () => {
    const server = await start();
    const room = await createRoom(server);
    server.store.rooms.verifyRoomPassword = () => {
      throw new Error('no password check expected');
    };
    for (const extra of [{}, { password: '' }, { password: 'anything' }]) {
      joined(await postJoin(server, room.joinToken, person('Alex', extra)));
    }
  });
});

describe('POST /api/rooms/{joinToken}/join: a full room', () => {
  it("gives 409 room_full with checkRoomCapacity's message to the third person in a room for 2", async () => {
    const server = await start();
    const room = await createRoom(server, { name: 'Quick sync', maxParticipants: 2 });
    joined(await postJoin(server, room.joinToken, person('Sam')));
    joined(await postJoin(server, room.joinToken, person('Maya')));
    expect(errorOf(await postJoin(server, room.joinToken, person('Alex')))).toEqual({
      status: 409,
      code: 'room_full',
      message: fullMessage('Quick sync', 2),
    });
    expect(server.participants.count(room.id)).toBe(2);
  });
});

describe('POST /api/rooms/{joinToken}/join: check order', () => {
  // Shape (400), room exists (404), name (400), password (403), capacity (409), as the mock's join().
  it.each([
    ['unknown token, body missing displayName: 400 shape', 'unknown', { micOn: true, camOn: true }, { status: 400, code: 'invalid_input', message: 'Add "displayName".' }],
    ['unknown token, blank name, wrong password: 404', 'unknown', person('   ', { password: 'wrong' }), NOT_FOUND],
    ['blank name, wrong password, full room: 400 name', 'full', person('   ', { password: 'wrong' }), BLANK_NAME],
    ['wrong password, full room: 403', 'full', person('Alex', { password: 'wrong' }), WRONG_PASSWORD],
    ['missing password, full room: 403', 'full', person('Alex'), WRONG_PASSWORD],
    ['right password, full room: 409', 'full', person('Alex', { password: 'friday' }), { status: 409, code: 'room_full', message: fullMessage('Quick sync', 2) }],
  ] as const)('%s', async (_label, target, body, expected) => {
    const server = await start({ now: () => 5_000 });
    const room = await createRoom(server, { name: 'Quick sync', maxParticipants: 2, password: 'friday' });
    joined(await postJoin(server, room.joinToken, person('Sam', { password: 'friday' })));
    joined(await postJoin(server, room.joinToken, person('Maya', { password: 'friday' })));
    server.store.rooms.setEmptySince(room.id, 5_000); // so a failed join could be seen to change it

    const token = target === 'unknown' ? 'UnknownToken2345' : room.joinToken;
    expect(errorOf(await postJoin(server, token, body))).toEqual(expected);
    // A failed join changes neither the count nor emptySince.
    expect(server.participants.count(room.id)).toBe(2);
    expect(server.store.rooms.getById(room.id)?.emptySince).toBe(5_000);
  });

  it('a failed join on an empty room leaves emptySince and the count as they were', async () => {
    const server = await start({ now: () => 42 });
    const room = await createRoom(server, { password: 'friday', maxParticipants: 2 });
    await postJoin(server, room.joinToken, person('   '));
    await postJoin(server, room.joinToken, person('Alex', { password: 'nope' }));
    await postJoin(server, room.joinToken, '{');
    expect(server.store.rooms.getById(room.id)?.emptySince).toBe(42);
    expect(server.participants.count(room.id)).toBe(0);
  });
});

describe('POST /api/rooms/{joinToken}/join: concurrency and state', () => {
  it('two joins for the last seat of a passworded room: exactly one gets it', async () => {
    const server = await start();
    const room = await createRoom(server, { maxParticipants: 2, password: 'friday' });
    joined(await postJoin(server, room.joinToken, person('Sam', { password: 'friday' })));

    const responses = await Promise.all([
      postJoin(server, room.joinToken, person('Alex', { password: 'friday' })),
      postJoin(server, room.joinToken, person('Robin', { password: 'friday' })),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(JSON.parse((await getPreview(server, room.joinToken)).body).participantCount).toBe(2);
  });

  it('six joins at once to an empty room for 4: four get in, two are refused', async () => {
    const server = await start();
    const room = await createRoom(server, { maxParticipants: 4 });
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, i) => postJoin(server, room.joinToken, person(`Person ${i}`))),
    );
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(4);
    expect(statuses.filter((s) => s === 409)).toHaveLength(2);
    expect(server.participants.count(room.id)).toBe(4);
  });

  it('gives 404 and adds nobody if the room is deleted while the password is checked', async () => {
    const server = await start();
    const room = await createRoom(server, { password: 'friday' });
    const realCheck = server.store.rooms.verifyRoomPassword;
    server.store.rooms.verifyRoomPassword = async (id, candidate) => {
      const result = await realCheck(id, candidate);
      server.store.rooms.delete(id);
      return result;
    };
    expect(errorOf(await postJoin(server, room.joinToken, person('Alex', { password: 'friday' })))).toEqual(NOT_FOUND);
    expect(server.participants.count(room.id)).toBe(0);
  });

  it('a failed store write gives 500 server_unavailable, adds nobody and logs no secret', async () => {
    const logged: string[] = [];
    const server = await start({ logError: (line) => logged.push(line) });
    const room = await createRoom(server, { password: 'secret-pw-123' });
    server.store.rooms.setEmptySince = () => {
      throw new Error('database is locked');
    };
    const response = await postJoin(server, room.joinToken, person('Alex', { password: 'secret-pw-123' }));
    expect(errorOf(response)).toEqual({
      status: 500,
      code: 'server_unavailable',
      message: "Something went wrong on the host's server. Try again.",
    });
    expect(server.participants.count(room.id)).toBe(0);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('POST /api/rooms/:joinToken/join');
    expect(logged[0]).toContain('database is locked');
    expect(logged[0]).not.toContain('secret-pw-123');
    expect(logged[0]).not.toContain(room.joinToken);
    expect(logged[0]).not.toMatch(/[A-Za-z0-9_-]{43}/); // no session token
  });

  it('after a restart the rooms are still there, empty, and earlier session tokens are unknown', async () => {
    const dataDir = newDataDir();
    const first = await start({ dataDir });
    const persistent = await createRoom(first, { type: 'persistent' });
    const temporary = await createRoom(first, { type: 'temporary', name: 'Quick sync' });
    const a = joined(await postJoin(first, persistent.joinToken, person('Sam')));
    const b = joined(await postJoin(first, temporary.joinToken, person('Maya')));
    await first.stop();

    const second = await start({ dataDir });
    for (const room of [persistent, temporary]) {
      const response = await getPreview(second, room.joinToken);
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toMatchObject({ roomId: room.id, participantCount: 0 });
    }
    expect(second.participants.findBySessionToken(a.sessionToken)).toBeUndefined();
    expect(second.participants.findBySessionToken(b.sessionToken)).toBeUndefined();
  });

  it('neither endpoint exists on the host port', async () => {
    const server = await start();
    const room = await createRoom(server);
    expect(errorOf(await getPreview(server, room.joinToken, server.host.port))).toMatchObject({ status: 404, code: 'not_found' });
    expect(
      errorOf(await postJoin(server, room.joinToken, person(), { port: server.host.port })),
    ).toMatchObject({ status: 404, code: 'not_found' });
    expect(server.participants.count(room.id)).toBe(0);
  });
});
