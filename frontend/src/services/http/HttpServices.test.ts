import { afterEach, describe, expect, it, vi } from 'vitest';
import { isServiceError, ServiceError } from '../errors';
import type { MeetingSession } from '../MeetingServices';
import type { SessionEvent, SessionSnapshot } from '../types';
import { REQUEST_TIMEOUT_MS } from './HttpClient';
import { HttpRoomsService } from './HttpRoomsService';
import { HttpSession, sessionCredentials } from './HttpSession';

// Unit tests with a fake `fetch`. realServer.test.ts runs the same services against the
// real server.

interface Call {
  url: string;
  init: RequestInit;
}

type Answer = Response | Promise<Response> | (() => Response | Promise<Response>);

const TOKEN = 'secret-session-token-1234';

function fakeFetch(...answers: Answer[]) {
  const calls: Call[] = [];
  const queue = [...answers];
  const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    const next = queue.shift();
    if (next === undefined) throw new Error(`Unexpected request ${String(input)}`);
    return Promise.resolve(typeof next === 'function' ? next() : next);
  });
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const noContent = () => new Response(null, { status: 204 });
const apiError = (status: number, code: string, message: string) => json(status, { code, message });

const preview = {
  roomId: 'r1',
  name: 'Family Sunday',
  type: 'persistent',
  participantCount: 1,
  maxParticipants: 4,
  passwordRequired: true,
};

const snapshot: SessionSnapshot = {
  roomId: 'r1',
  roomName: 'Family Sunday',
  roomType: 'persistent',
  hasPassword: true,
  maxParticipants: 4,
  joinUrl: 'http://127.0.0.1:5173/r/abc',
  selfId: 'p2',
  participants: [
    { id: 'p1', displayName: 'Sam', micOn: true, camOn: true, isSelf: false },
    { id: 'p2', displayName: 'Alex', micOn: true, camOn: true, isSelf: true },
  ],
  activeSpeakerId: null,
  messages: [],
  files: [],
  storage: { usedBytes: 0, limitBytes: 500 },
  maxFileBytes: 50,
  connection: { state: 'connected', quality: 'good', latencyMs: null, packetLossPct: null },
};

const media = { iceServers: [], iceTransportPolicy: 'all', maxVideoBitrateKbps: 1500 };
const joined = () => json(201, { sessionToken: TOKEN, session: snapshot, media });

const request = { displayName: 'Alex', micOn: true, camOn: false };

async function errorOf(promise: Promise<unknown>): Promise<ServiceError> {
  const error = await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e,
  );
  expect(isServiceError(error), `expected a ServiceError, got ${String(error)}`).toBe(true);
  return error as ServiceError;
}

async function joinWith(...after: Answer[]) {
  const fake = fakeFetch(joined(), ...after);
  const rooms = new HttpRoomsService({ fetch: fake.fetch });
  const session = (await rooms.join('abc', request)) as HttpSession;
  return { ...fake, rooms, session };
}

function headersOf(call: Call): Record<string, string> {
  return Object.fromEntries(new Headers(call.init.headers).entries());
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('HTTP rooms service', () => {
  it('gets the preview from GET /api/rooms/{token}', async () => {
    const { calls, fetch } = fakeFetch(json(200, preview));
    const rooms = new HttpRoomsService({ fetch });
    expect(await rooms.getPreview('abc')).toEqual(preview);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/rooms/abc');
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.body).toBeUndefined();
  });

  it('puts any token only into the rooms path', async () => {
    for (const token of ['a/b', 'x?y=1', 'a#b', '../session']) {
      const { calls, fetch } = fakeFetch(
        apiError(404, 'not_found', 'This room does not exist.'),
        apiError(404, 'not_found', 'This room does not exist.'),
      );
      const rooms = new HttpRoomsService({ fetch });
      expect((await errorOf(rooms.getPreview(token))).code).toBe('not_found');
      expect((await errorOf(rooms.join(token, request))).code).toBe('not_found');
      const encoded = encodeURIComponent(token);
      expect(calls.map((c) => c.url)).toEqual([`/api/rooms/${encoded}`, `/api/rooms/${encoded}/join`]);
      for (const { url } of calls) {
        const parsed = new URL(url, 'http://127.0.0.1');
        expect(parsed.search).toBe('');
        expect(parsed.hash).toBe('');
        expect(parsed.pathname.split('/')).toHaveLength(url.endsWith('/join') ? 5 : 4);
      }
    }
  });

  it('joins with POST /api/rooms/{token}/join and a JSON body', async () => {
    const { calls, session } = await joinWith();
    expect(calls[0].url).toBe('/api/rooms/abc/join');
    expect(calls[0].init.method).toBe('POST');
    expect(headersOf(calls[0])['content-type']).toBe('application/json');
    expect(headersOf(calls[0]).authorization).toBeUndefined();
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ displayName: 'Alex', micOn: true, camOn: false });
    expect(session.snapshot).toEqual(snapshot);
  });

  it('sends the password only when one is given', async () => {
    const { calls, fetch } = fakeFetch(joined(), joined());
    const rooms = new HttpRoomsService({ fetch });
    await rooms.join('abc', { ...request, password: 'sunday' });
    await rooms.join('abc', { ...request, password: undefined });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ ...request, password: 'sunday' });
    expect(JSON.parse(String(calls[1].init.body))).not.toHaveProperty('password');
  });

  it('keeps the session token out of storage, URLs, the console and the session interface', async () => {
    const log = vi.spyOn(console, 'log');
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    const info = vi.spyOn(console, 'info');
    const debug = vi.spyOn(console, 'debug');
    const { calls, session } = await joinWith(noContent(), json(200, snapshot), noContent());
    await session.setMedia({ micOn: false, camOn: false });
    await session.reconnect();
    await session.leave();

    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).not.toContain(TOKEN);
    expect(window.location.href).not.toContain(TOKEN);
    for (const call of calls) expect(call.url).not.toContain(TOKEN);
    for (const spy of [log, warn, error, info, debug]) expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN);
    // Not a property of the session object (private fields), so it can't be spread or serialised.
    expect(JSON.stringify(session)).not.toContain(TOKEN);
    expect(Object.values(session)).not.toContain(TOKEN);
    expect(sessionCredentials(session)).toEqual({ sessionToken: TOKEN, media });
  });

  it('refuses a join response that is not what the contract describes', async () => {
    for (const body of [{}, { sessionToken: TOKEN, session: snapshot }, { sessionToken: 5, session: snapshot, media }]) {
      const { fetch } = fakeFetch(json(201, body));
      const error = await errorOf(new HttpRoomsService({ fetch }).join('abc', request));
      expect(error.code).toBe('server_unavailable');
    }
  });
});

describe('HTTP session', () => {
  it('sends the bearer token with every session call', async () => {
    const { calls, session } = await joinWith(noContent(), noContent(), json(200, snapshot), noContent());
    await session.rename('Alexandra');
    await session.setMedia({ micOn: false, camOn: true });
    await session.reconnect();
    await session.leave();
    expect(calls.slice(1).map((c) => [c.init.method, c.url, headersOf(c).authorization])).toEqual([
      ['PATCH', '/api/session/me', `Bearer ${TOKEN}`],
      ['PATCH', '/api/session/me', `Bearer ${TOKEN}`],
      ['GET', '/api/session', `Bearer ${TOKEN}`],
      ['DELETE', '/api/session', `Bearer ${TOKEN}`],
    ]);
  });

  it('renames and sets media with PATCH /api/session/me as JSON', async () => {
    const { calls, session } = await joinWith(noContent(), noContent());
    await expect(session.rename('Alexandra')).resolves.toBeUndefined();
    await expect(session.setMedia({ micOn: false, camOn: true })).resolves.toBeUndefined();
    const [rename, setMedia] = calls.slice(1);
    expect(headersOf(rename)['content-type']).toBe('application/json');
    expect(JSON.parse(String(rename.init.body))).toEqual({ displayName: 'Alexandra' });
    expect(headersOf(setMedia)['content-type']).toBe('application/json');
    expect(JSON.parse(String(setMedia.init.body))).toEqual({ micOn: false, camOn: true });
  });

  it('echoes an accepted PATCH to its own listeners as participant-updated for self', async () => {
    const { session } = await joinWith(noContent(), noContent());
    const events: SessionEvent[] = [];
    session.subscribe((e) => events.push(e));
    await session.setMedia({ micOn: false, camOn: true });
    await session.rename('Alexandra');
    expect(events).toEqual([
      { type: 'participant-updated', participant: { id: 'p2', displayName: 'Alex', micOn: false, camOn: true, isSelf: true } },
      { type: 'participant-updated', participant: { id: 'p2', displayName: 'Alexandra', micOn: false, camOn: true, isSelf: true } },
    ]);
  });

  it('sends no echo when the server refuses the PATCH', async () => {
    const { session } = await joinWith(
      apiError(400, 'invalid_input', 'Names can be up to 60 characters.'),
      apiError(401, 'not_in_room', 'You are no longer in this room.'),
    );
    const events: SessionEvent[] = [];
    session.subscribe((e) => events.push(e));
    const invalid = await errorOf(session.rename('x'.repeat(61)));
    expect([invalid.code, invalid.message]).toEqual(['invalid_input', 'Names can be up to 60 characters.']);
    expect((await errorOf(session.setMedia({ micOn: false, camOn: false }))).code).toBe('not_in_room');
    expect(events).toEqual([]);
  });

  it('leaves with a keepalive DELETE /api/session without a body, sent at once', async () => {
    const { calls, session } = await joinWith(noContent());
    const leaving = session.leave();
    // Sent synchronously, so a leave from the pagehide handler goes out before the page is gone.
    expect(calls).toHaveLength(2);
    await leaving;
    const call = calls[1];
    expect([call.init.method, call.url, call.init.keepalive]).toEqual(['DELETE', '/api/session', true]);
    expect(call.init.body).toBeUndefined();
    expect(headersOf(call)).toEqual({ authorization: `Bearer ${TOKEN}` });
  });

  it('is closed once the leave has succeeded', async () => {
    const { calls, session } = await joinWith(noContent());
    const listener = vi.fn();
    session.subscribe(listener);
    await session.leave();
    session.deliver({ type: 'active-speaker', participantId: 'p1' });
    await session.leave();
    expect((await errorOf(session.rename('Alexandra'))).code).toBe('not_in_room');
    expect((await errorOf(session.setMedia({ micOn: false, camOn: false }))).code).toBe('not_in_room');
    expect(calls).toHaveLength(2);
    expect(listener).not.toHaveBeenCalled();
  });

  it('sends one leave when leave is called twice at once', async () => {
    const { calls, session } = await joinWith(noContent());
    await Promise.all([session.leave(), session.leave()]);
    expect(calls).toHaveLength(2);
  });

  it('stays open when the leave fails, so it can be tried again', async () => {
    const { calls, session } = await joinWith(() => Promise.reject(new TypeError('Failed to fetch')), noContent(), noContent());
    expect((await errorOf(session.leave())).code).toBe('server_unavailable');
    await session.rename('Alexandra');
    await session.leave();
    expect(calls.map((c) => c.init.method)).toEqual(['POST', 'DELETE', 'PATCH', 'DELETE']);
  });

  it('checks the session with GET /api/session on reconnect, without changing anything', async () => {
    const { calls, session } = await joinWith(
      json(200, { ...snapshot, roomName: 'Renamed' }),
      apiError(401, 'not_in_room', 'You are no longer in this room.'),
    );
    const listener = vi.fn();
    session.subscribe(listener);
    await expect(session.reconnect()).resolves.toBeUndefined();
    expect(calls[1].init.method).toBe('GET');
    expect(calls[1].url).toBe('/api/session');
    expect((await errorOf(session.reconnect())).code).toBe('not_in_room');
    expect(session.snapshot).toEqual(snapshot);
    expect(listener).not.toHaveBeenCalled();
  });

  it('delivers events to subscribers until they unsubscribe (the seam for #10)', async () => {
    const { session } = await joinWith();
    const first = vi.fn();
    const second = vi.fn();
    const stop = session.subscribe(first);
    session.subscribe(second);
    const event: SessionEvent = { type: 'participant-left', participantId: 'p1' };
    session.deliver(event);
    stop();
    session.deliver(event);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledWith(event);
  });

  it('uses the latest self from delivered events for the next echo', async () => {
    const { session } = await joinWith(noContent());
    const events: SessionEvent[] = [];
    session.subscribe((e) => events.push(e));
    session.deliver({ type: 'participant-updated', participant: { ...snapshot.participants[1], displayName: 'Al', isSelf: true } });
    await session.setMedia({ micOn: false, camOn: false });
    expect(events[1]).toEqual({
      type: 'participant-updated',
      participant: { id: 'p2', displayName: 'Al', micOn: false, camOn: false, isSelf: true },
    });
  });

  it('rejects chat and files without a request until #11–#13 connect them', async () => {
    const { calls, session } = await joinWith();
    const attempts: Promise<unknown>[] = [
      session.sendChat('hello'),
      session.uploadFile(new File(['x'], 'a.txt')),
      session.downloadFile('f1'),
      session.downloadAllFiles(),
    ];
    for (const attempt of attempts) {
      const error = await errorOf(attempt);
      expect(error.code).toBe('server_unavailable');
      expect(error.message).toMatch(/isn't connected to the server yet/);
    }
    expect(calls).toHaveLength(1);
  });

  it('has no audio levels yet: the listener is never called', async () => {
    const { session } = await joinWith();
    vi.useFakeTimers();
    const listener = vi.fn();
    const stop = session.watchAudioLevels(listener);
    vi.advanceTimersByTime(5000);
    expect(typeof stop).toBe('function');
    stop();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('HTTP errors', () => {
  const cases: Array<[number, string, (rooms: HttpRoomsService, session: MeetingSession) => Promise<unknown>]> = [
    [400, 'invalid_input', (rooms) => rooms.join('abc', { ...request, displayName: ' ' })],
    [400, 'invalid_input', (_, session) => session.rename(' ')],
    [403, 'wrong_password', (rooms) => rooms.join('abc', { ...request, password: 'nope' })],
    [404, 'not_found', (rooms) => rooms.getPreview('abc')],
    [409, 'room_full', (rooms) => rooms.join('abc', request)],
    [401, 'not_in_room', (_, session) => session.rename('Alexandra')],
    [401, 'not_in_room', (_, session) => session.setMedia({ micOn: true, camOn: true })],
    [401, 'not_in_room', (_, session) => session.reconnect()],
    [503, 'server_unavailable', (rooms) => rooms.getPreview('abc')],
  ];

  it.each(cases)('maps %i %s with the server message', async (status, code, call) => {
    const message = `Server says ${code}.`;
    const { session, fetch } = await joinWith(apiError(status, code, message));
    // The join above used the first answer; this call gets the error.
    const rooms = new HttpRoomsService({ fetch });
    const error = await errorOf(call(rooms, session));
    expect([error.code, error.message]).toEqual([code, message]);
  });

  const unavailable: Array<[string, Answer, string?]> = [
    ['a fetch that throws', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['an empty 500 from the dev proxy', new Response(null, { status: 500 })],
    ['a 502 with a text body', new Response('Bad gateway', { status: 502 })],
    ['an error body without a code', json(500, { error: 'boom' })],
    ['rate_limited', apiError(429, 'rate_limited', 'Too many tries. Wait a minute.'), 'Too many tries. Wait a minute.'],
    ['unauthorized', apiError(401, 'unauthorized', 'Sign in again.'), 'Sign in again.'],
    ['forbidden', apiError(403, 'forbidden', 'Not from here.'), 'Not from here.'],
    ['a 200 that is not JSON', new Response('<html>', { status: 200 })],
    ['a 200 with the wrong JSON', json(200, { hello: 'world' })],
    ['a 200 with an empty body', new Response(null, { status: 200 })],
    ['a body that breaks while arriving', () => new Response(new ReadableStream({ pull: (c) => c.error(new TypeError('network')) }), { status: 200 })],
  ];

  it.each(unavailable)('gives server_unavailable for %s', async (_, answer, message) => {
    const { fetch } = fakeFetch(answer);
    const error = await errorOf(new HttpRoomsService({ fetch }).getPreview('abc'));
    expect(error.code).toBe('server_unavailable');
    expect(error.message).toBe(message ?? new ServiceError('server_unavailable').message);
  });

  it(`aborts a request after ${REQUEST_TIMEOUT_MS / 1000} seconds`, async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetch = vi.fn((_: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError'))),
      );
    }) as unknown as typeof globalThis.fetch;
    const result = errorOf(new HttpRoomsService({ fetch }).getPreview('abc'));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    expect((await result).code).toBe('server_unavailable');
  });

  it('times out even when the fetch ignores the abort', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof globalThis.fetch;
    const result = errorOf(new HttpRoomsService({ fetch }).getPreview('abc'));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect((await result).code).toBe('server_unavailable');
  });

  it('lets no raw TypeError or DOMException escape', async () => {
    const answers: Answer[] = [
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => Promise.reject(new DOMException('The operation was aborted.', 'AbortError')),
      () => {
        throw new TypeError('Invalid URL');
      },
    ];
    for (const answer of answers) {
      const { fetch } = fakeFetch(answer);
      const error = await errorOf(new HttpRoomsService({ fetch }).getPreview('abc'));
      expect(error).toBeInstanceOf(ServiceError);
      expect(error.code).toBe('server_unavailable');
    }
  });
});
