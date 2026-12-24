import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiError, unwrap } from './errors.js';
import { buildHostApp, buildParticipantApp, BIND_ADDRESS, MAX_PARAM_LENGTH, type RouteInfo } from './server.js';
import { checkDisplayName, checkRoomCapacity, checkUpload } from './shared/rules.js';
import { parseRawResponse, rawExchange, send, type FullResponse, type SendOptions } from './test/net.js';
import { describeSchemaError } from './validation.js';

// The routes in this file exist only here: they are registered on apps from
// buildParticipantApp() / buildHostApp() before ready(), never shipped in the server.

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

/** Builds an app, lets the test add routes, then listens on a free port. */
async function serve(
  addRoutes: (app: FastifyInstance) => void = () => {},
  build: typeof buildParticipantApp = buildParticipantApp,
) {
  const logged: string[] = [];
  const app = build({ logError: (line) => logged.push(line) });
  apps.push(app);
  addRoutes(app);
  await app.listen({ host: BIND_ADDRESS, port: 0 });
  const { port } = app.server.address() as { port: number };
  return {
    app,
    port,
    logged,
    call: (method: string, path: string, options: Omit<SendOptions, 'method' | 'path'> = {}) =>
      send(port, { method, path, ...options }),
    postJson: (path: string, body: string) => send(port, { method: 'POST', path, body, contentType: 'application/json' }),
  };
}

/** Status and parsed body; also checks the body is exactly `{ code, message }` and the content type. */
function errorOf(response: FullResponse): { status: number; code: string; message: string } {
  expect(response.contentType).toBe('application/json; charset=utf-8');
  const body = JSON.parse(response.body) as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(['code', 'message']);
  expect(typeof body.message).toBe('string');
  expect(response.body).not.toMatch(/statusCode|"error"|stack|FST_ERR|\bat .*\(/);
  return { status: response.status, code: body.code as string, message: body.message as string };
}

const UNEXPECTED = {
  status: 500,
  code: 'server_unavailable',
  message: "Something went wrong on the host's server. Try again.",
};

describe('thrown ApiErrors', () => {
  it('from an async handler, a sync handler and an onRequest hook give their status and Error body', async () => {
    const { call } = await serve((app) => {
      app.get('/test/async', async () => {
        throw new ApiError('room_full', 'Book club is full.');
      });
      app.get('/test/sync', () => {
        throw new ApiError('wrong_password');
      });
      app.get(
        '/test/hook',
        {
          onRequest: async () => {
            throw new ApiError('unauthorized');
          },
        },
        async () => ({ reached: true }),
      );
    });

    expect(errorOf(await call('GET', '/test/async'))).toEqual({
      status: 409,
      code: 'room_full',
      message: 'Book club is full.',
    });
    expect(errorOf(await call('GET', '/test/sync'))).toEqual({
      status: 403,
      code: 'wrong_password',
      message: "That password doesn't match.",
    });
    expect(errorOf(await call('GET', '/test/hook'))).toEqual({
      status: 401,
      code: 'unauthorized',
      message: 'Please sign in to the dashboard again.',
    });
  });

  it('work the same on the host port', async () => {
    const { call } = await serve((app) => {
      app.get('/api/host/test', async () => {
        throw new ApiError('forbidden');
      });
    }, buildHostApp);
    expect(errorOf(await call('GET', '/api/host/test'))).toMatchObject({ status: 403, code: 'forbidden' });
  });

  it('send Retry-After for rate_limited always, for server_unavailable when given, and never otherwise', async () => {
    const { call } = await serve((app) => {
      for (const [name, seconds] of [['a', 0.2], ['b', 2.3], ['c', 60]] as const) {
        app.get(`/test/limited/${name}`, async () => {
          throw new ApiError('rate_limited', { retryAfterSeconds: seconds });
        });
      }
      app.get('/test/unavailable/with', async () => {
        throw new ApiError('server_unavailable', { retryAfterSeconds: 4.5 });
      });
      app.get('/test/unavailable/without', async () => {
        throw new ApiError('server_unavailable');
      });
      app.get('/test/other', async (_request, reply) => {
        reply.header('retry-after', '9'); // set before the error: still never sent
        throw new ApiError('invalid_input');
      });
    });

    const expectations: Array<[string, string]> = [
      ['/test/limited/a', '1'],
      ['/test/limited/b', '3'],
      ['/test/limited/c', '60'],
    ];
    for (const [path, header] of expectations) {
      const response = await call('GET', path);
      expect(errorOf(response)).toMatchObject({ status: 429, code: 'rate_limited' });
      expect(response.headers['retry-after'], path).toBe(header);
    }

    const withRetry = await call('GET', '/test/unavailable/with');
    expect(errorOf(withRetry)).toMatchObject({ status: 503, code: 'server_unavailable' });
    expect(withRetry.headers['retry-after']).toBe('5');
    const withoutRetry = await call('GET', '/test/unavailable/without');
    expect(errorOf(withoutRetry).status).toBe(503);
    expect(withoutRetry.headers['retry-after']).toBeUndefined();
    const other = await call('GET', '/test/other');
    expect(errorOf(other).status).toBe(400);
    expect(other.headers['retry-after']).toBeUndefined();
    expect((await call('GET', '/nowhere')).headers['retry-after']).toBeUndefined();
  });
});

describe('shared rule results through unwrap', () => {
  it('give the violation code, its status and the message unchanged', async () => {
    const limits = { maxFileBytes: 100, roomStorageBytes: 500, totalStorageBytes: 1000 };
    const { call } = await serve((app) => {
      app.get('/test/name', async () => unwrap(checkDisplayName('')));
      app.get('/test/file', async () => unwrap(checkUpload(101, { roomUsedBytes: 0, totalUsedBytes: 0 }, limits)));
      app.get('/test/room-storage', async () =>
        unwrap(checkUpload(100, { roomUsedBytes: 401, totalUsedBytes: 401 }, limits)),
      );
      app.get('/test/total-storage', async () =>
        unwrap(checkUpload(100, { roomUsedBytes: 0, totalUsedBytes: 901 }, limits)),
      );
      app.get('/test/full', async () => unwrap(checkRoomCapacity({ name: 'Weekly sync', maxParticipants: 4 }, 4)));
    });

    expect(errorOf(await call('GET', '/test/name'))).toEqual({
      status: 400,
      code: 'invalid_input',
      message: 'Enter a name so others know who you are.',
    });
    expect(errorOf(await call('GET', '/test/file'))).toEqual({
      status: 413,
      code: 'file_too_large',
      message: 'This file is larger than the allowed size.',
    });
    expect(errorOf(await call('GET', '/test/room-storage'))).toEqual({
      status: 507,
      code: 'room_storage_full',
      message: "This room's storage is full.",
    });
    expect(errorOf(await call('GET', '/test/total-storage'))).toEqual({
      status: 507,
      code: 'total_storage_full',
      message: "The host's storage is full.",
    });
    expect(errorOf(await call('GET', '/test/full'))).toEqual({
      status: 409,
      code: 'room_full',
      message: 'Weekly sync allows 4 people and all of them are in the call.',
    });
  });
});

describe('unexpected errors', () => {
  it('give 500 server_unavailable without the original text, and log the route pattern only', async () => {
    const token = 'Sec4etTokenAbcd9';
    const { call, logged } = await serve((app) => {
      app.post('/api/rooms/:joinToken/join', async () => {
        throw new Error('database exploded: secret detail');
      });
      app.get('/test/string', async () => {
        throw 'a plain string with secret detail';
      });
      app.get('/test/sync', () => {
        throw new TypeError('secret detail');
      });
      app.get(
        '/test/serialization',
        {
          schema: {
            response: {
              200: {
                type: 'object',
                required: ['status'],
                properties: { status: { type: 'string' } },
              },
            },
          },
        },
        async () => ({ notStatus: 'secret detail' }),
      );
    });

    const join = await call('POST', `/api/rooms/${token}/join`, { body: '{}', contentType: 'application/json' });
    expect(errorOf(join)).toEqual(UNEXPECTED);
    expect(join.body).not.toContain('secret');
    for (const path of ['/test/string', '/test/sync', '/test/serialization']) {
      const response = await call('GET', path);
      expect(errorOf(response), path).toEqual(UNEXPECTED);
      expect(response.body).not.toContain('secret');
    }

    expect(logged).toHaveLength(4);
    expect(logged[0]).toContain('POST /api/rooms/:joinToken/join');
    expect(logged[0]).toContain('database exploded'); // the error and its stack go to the log
    expect(logged[0]).toMatch(/\n\s+at /);
    expect(logged[0]).not.toContain(token);
    expect(logged[1]).toContain('GET /test/string');
    expect(logged[1]).toContain('a plain string');
    expect(logged[3]).toContain('GET /test/serialization');
  });

  it('are logged to stderr when no logger is given', async () => {
    const app = buildParticipantApp();
    apps.push(app);
    app.get('/test/boom', async () => {
      throw new Error('boom');
    });
    const original = console.error;
    const lines: unknown[] = [];
    console.error = (line: unknown) => lines.push(line);
    try {
      const response = await app.inject({ method: 'GET', url: '/test/boom' });
      expect(response.statusCode).toBe(500);
    } finally {
      console.error = original;
    }
    expect(String(lines[0])).toContain('GET /test/boom');
  });
});

describe('unknown paths', () => {
  const noRoute = { status: 404, code: 'not_found', message: 'There is nothing at this address.' };

  it('give 404 not_found on both ports, for any method', async () => {
    const participant = await serve();
    const host = await serve(() => {}, buildHostApp);
    for (const { call } of [participant, host]) {
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
        expect(errorOf(await call(method, '/no/such/path')), method).toEqual(noRoute);
      }
      expect(errorOf(await call('GET', '/'))).toEqual(noRoute);
    }
  });

  it('give 404 not_found for a route with the wrong method', async () => {
    const participant = await serve();
    expect(errorOf(await participant.call('DELETE', '/api/health'))).toEqual(noRoute);
    const host = await serve(() => {}, buildHostApp);
    expect(errorOf(await host.call('POST', '/api/host/health'))).toEqual(noRoute);
  });

  it('stay 404 whatever body they are sent', async () => {
    const { call } = await serve();
    expect(errorOf(await call('POST', '/nowhere', { body: '{"a":', contentType: 'application/json' }))).toEqual(noRoute);
    expect(errorOf(await call('POST', '/nowhere', { body: 'hello', contentType: 'text/plain' }))).toEqual(noRoute);
  });
});

describe('request bodies', () => {
  const roomSchema = {
    body: {
      type: 'object',
      required: ['displayName'],
      additionalProperties: false,
      properties: {
        displayName: { type: 'string' },
        maxParticipants: { type: 'integer' },
        micOn: { type: 'boolean' },
        type: { type: 'string', enum: ['persistent', 'temporary'] },
        short: { type: 'string', minLength: 2, maxLength: 5 },
        count: { type: 'integer', minimum: 1, maximum: 9 },
        media: {
          type: 'object',
          required: ['kind'],
          additionalProperties: false,
          properties: { kind: { type: 'string', enum: ['audio', 'video'] } },
        },
      },
    },
  } as const;

  async function serveBodies() {
    return serve((app) => {
      app.post('/test/body', { schema: roomSchema }, async (request) => ({ received: request.body }));
    });
  }

  it('accepts a valid body unchanged', async () => {
    const { postJson } = await serveBodies();
    const response = await postJson('/test/body', '{"displayName":"Ana","maxParticipants":4,"media":{"kind":"audio"}}');
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      received: { displayName: 'Ana', maxParticipants: 4, media: { kind: 'audio' } },
    });
  });

  it('refuse each kind of schema violation with one readable sentence naming the field', async () => {
    const { postJson } = await serveBodies();
    const cases: Array<[string, string]> = [
      ['{}', 'Add "displayName".'],
      ['{"displayName":5}', '"displayName" must be text.'],
      ['{"displayName":"A","maxParticipants":"4"}', '"maxParticipants" must be a whole number.'],
      ['{"displayName":"A","maxParticipants":4.5}', '"maxParticipants" must be a whole number.'],
      ['{"displayName":"A","micOn":"true"}', '"micOn" must be true or false.'],
      ['{"displayName":"A","foo":1}', '"foo" isn\'t an accepted field.'],
      ['{"displayName":"A","type":"forever"}', '"type" must be "persistent" or "temporary".'],
      ['{"displayName":"A","short":"x"}', '"short" must be at least 2 characters.'],
      ['{"displayName":"A","short":"xxxxxx"}', '"short" can be up to 5 characters.'],
      ['{"displayName":"A","count":0}', '"count" must be at least 1.'],
      ['{"displayName":"A","count":10}', '"count" can be at most 9.'],
      ['{"displayName":"A","media":{"kind":"screen"}}', '"media.kind" must be "audio" or "video".'],
      ['{"displayName":"A","media":{}}', 'Add "media.kind".'],
      ['{"displayName":"A","media":{"kind":"audio","x":1}}', '"media.x" isn\'t an accepted field.'],
      ['{"displayName":"A","media":"audio"}', '"media" must be an object.'],
    ];
    for (const [body, message] of cases) {
      const error = errorOf(await postJson('/test/body', body));
      expect(error, body).toEqual({ status: 400, code: 'invalid_input', message });
      expect(error.message, body).not.toMatch(/must NOT|body\/|\/\w|instancePath/);
    }
  });

  it('name the accepted fields when too few are sent (minProperties, #7)', async () => {
    const { postJson } = await serve((app) => {
      const flags = { micOn: { type: 'boolean' }, camOn: { type: 'boolean' } };
      app.post(
        '/test/some',
        {
          schema: {
            body: {
              type: 'object',
              additionalProperties: false,
              minProperties: 1,
              properties: {
                displayName: { type: 'string' },
                media: { type: 'object', minProperties: 1, properties: flags },
                pair: { type: 'object', minProperties: 2, properties: flags },
              },
            },
          },
        },
        async () => ({ ok: true }),
      );
    });
    const cases: Array<[string, string]> = [
      ['{}', 'Send at least one of "displayName", "media" or "pair".'],
      ['{"media":{}}', '"media" needs at least one of "micOn" or "camOn".'],
      ['{"pair":{"micOn":true}}', '"pair" needs at least 2 fields.'],
    ];
    for (const [body, message] of cases) {
      expect(errorOf(await postJson('/test/some', body)), body).toEqual({ status: 400, code: 'invalid_input', message });
    }
    // Without a schema to read the names from, the sentence still reads well.
    expect(describeSchemaError({ keyword: 'minProperties', instancePath: '', params: { limit: 1 } })).toBe(
      'Send at least 1 field.',
    );
  });

  it('refuse a body that is not an object', async () => {
    const { postJson } = await serveBodies();
    for (const body of ['[]', '"x"', 'null', '42']) {
      expect(errorOf(await postJson('/test/body', body)), body).toEqual({
        status: 400,
        code: 'invalid_input',
        message: 'The request body must be a JSON object.',
      });
    }
  });

  it('refuse malformed JSON, an empty JSON body and prototype keys', async () => {
    const { postJson } = await serveBodies();
    const notJson = { status: 400, code: 'invalid_input', message: "The request body isn't valid JSON." };
    expect(errorOf(await postJson('/test/body', '{"name":'))).toEqual(notJson);
    expect(errorOf(await postJson('/test/body', ''))).toEqual(notJson);
    expect(errorOf(await postJson('/test/body', '{"displayName":"A","__proto__":{"x":1}}'))).toEqual(notJson);
    expect(errorOf(await postJson('/test/body', '{"displayName":"A","constructor":{"prototype":{"x":1}}}'))).toEqual(
      notJson,
    );
  });

  it('refuse a body that is not sent as JSON', async () => {
    const { call } = await serveBodies();
    const asJson = { status: 400, code: 'invalid_input', message: 'Send the request body as JSON.' };
    expect(errorOf(await call('POST', '/test/body', { body: '{"displayName":"A"}', contentType: 'text/plain' }))).toEqual(
      asJson,
    );
    expect(
      errorOf(await call('POST', '/test/body', { body: 'a=b', contentType: 'application/x-www-form-urlencoded' })),
    ).toEqual(asJson);
    expect(errorOf(await call('POST', '/test/body', { body: '{"displayName":"A"}' }))).toEqual(asJson);
  });

  it('refuse a body over 1 MiB as too large', async () => {
    const { postJson } = await serveBodies();
    const body = JSON.stringify({ displayName: 'x'.repeat(1024 * 1024) });
    expect(errorOf(await postJson('/test/body', body))).toEqual({
      status: 400,
      code: 'invalid_input',
      message: 'The request is too large.',
    });
  });
});

describe('route listing', () => {
  it('still has only the health routes: the test routes are not shipped', async () => {
    const participantRoutes: RouteInfo[] = [];
    const hostRoutes: RouteInfo[] = [];
    const participantApp = buildParticipantApp({ onRoute: (route) => participantRoutes.push(route) });
    const hostApp = buildHostApp({ onRoute: (route) => hostRoutes.push(route) });
    apps.push(participantApp, hostApp);
    await Promise.all([participantApp.ready(), hostApp.ready()]);
    expect([...new Set(participantRoutes.map((route) => route.url))]).toEqual(['/api/health']);
    expect([...new Set(hostRoutes.map((route) => route.url))]).toEqual(['/api/host/health']);
  });
});

const NO_ROUTE_BODY = '{"code":"not_found","message":"There is nothing at this address."}';

describe('URLs Fastify cannot decode or match', () => {
  it('a bad percent-encoding is the unknown-path 404 on both ports, without echoing the URL', async () => {
    const token = 'Sec4etTokenAbcd9';
    const participant = await serve((app) => {
      app.post('/api/rooms/:joinToken/join', async () => ({ joined: true }));
    });
    const host = await serve(() => {}, buildHostApp);
    const cases: Array<[typeof participant, string, string]> = [
      [participant, 'GET', '/%zz'],
      [participant, 'GET', '/api/health/%zz'],
      [participant, 'GET', '/api/host/%zz'],
      [participant, 'POST', `/api/rooms/${token}%zz/join`],
      [host, 'GET', '/api/host/health/%zz'],
      [host, 'GET', '/%zz'],
    ];
    for (const [server, method, path] of cases) {
      const response = await server.call(method, path);
      expect(errorOf(response), path).toEqual({ status: 404, code: 'not_found', message: 'There is nothing at this address.' });
      expect(response.body).toBe(NO_ROUTE_BODY);
      expect(response.body).not.toContain(token);
      expect(response.body).not.toContain('%zz');
    }
  });

  it('a path parameter over the length limit is the unknown-path 404', async () => {
    const { call } = await serve((app) => {
      app.get('/test/item/:id', async () => ({ found: true }));
    });
    expect((await call('GET', `/test/item/${'a'.repeat(MAX_PARAM_LENGTH)}`)).status).toBe(200);
    const response = await call('GET', `/test/item/${'a'.repeat(MAX_PARAM_LENGTH + 1)}`);
    expect(response.status).toBe(404);
    expect(response.body).toBe(NO_ROUTE_BODY);
  });
});

describe("requests Node's HTTP parser refuses", () => {
  const cases: Array<[string, string, string]> = [
    ['a garbage request line', 'GARBAGE\r\n\r\n', "The request couldn't be read."],
    [
      'Content-Length: abc',
      'POST /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: abc\r\n\r\n{}',
      "The request couldn't be read.",
    ],
    [
      'both Transfer-Encoding and Content-Length',
      'POST /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\nContent-Length: 3\r\n\r\n0\r\n\r\n',
      "The request couldn't be read.",
    ],
    [
      'headers over 16 KiB',
      `GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Big: ${'x'.repeat(20 * 1024)}\r\n\r\n`,
      'The request headers are too large.',
    ],
  ];

  it.each(cases)('%s gets a 400 invalid_input Error body and the connection closes', async (_name, raw, message) => {
    const { port } = await serve();
    const response = parseRawResponse(await rawExchange(port, raw));
    expect(response.status).toBe(400);
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(response.headers.connection).toBe('close');
    expect(JSON.parse(response.body)).toEqual({ code: 'invalid_input', message });
    expect(Number(response.headers['content-length'])).toBe(Buffer.byteLength(response.body));
  });

  it('an HTTP/1.1 request without a Host header gets a 400 invalid_input Error body', async () => {
    const { port } = await serve();
    const response = parseRawResponse(await rawExchange(port, 'GET /api/health HTTP/1.1\r\nConnection: close\r\n\r\n'));
    expect(response.status).toBe(400);
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(JSON.parse(response.body)).toEqual({ code: 'invalid_input', message: 'The request has no Host header.' });
    // HTTP/1.0 has no Host requirement.
    expect(parseRawResponse(await rawExchange(port, 'GET /api/health HTTP/1.0\r\n\r\n')).status).toBe(200);
  });

  it('the same on the host port', async () => {
    const { port } = await serve(() => {}, buildHostApp);
    const response = parseRawResponse(await rawExchange(port, 'GARBAGE\r\n\r\n'));
    expect(response.status).toBe(400);
    expect(JSON.parse(response.body)).toEqual({ code: 'invalid_input', message: "The request couldn't be read." });
  });
});

describe('requests while the server stops', () => {
  it('get 503 server_unavailable with an Error body instead of Fastify\'s own', async () => {
    let release!: () => void;
    let entered!: () => void;
    const inHandler = new Promise<void>((resolve) => (entered = resolve));
    const { app, port } = await serve((app) => {
      app.get('/test/slow', async () => {
        entered();
        await new Promise<void>((resolve) => (release = resolve));
        return { slow: true };
      });
    });
    apps.splice(apps.indexOf(app), 1); // closed by this test

    const socket = await import('node:net').then((net) => net.connect({ host: '127.0.0.1', port }));
    let received = '';
    socket.setEncoding('utf8').on('data', (chunk: string) => (received += chunk));
    socket.write('GET /test/slow HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
    await inHandler;
    const closed = app.close();
    socket.write('GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    await closed;
    await new Promise((resolve) => setTimeout(resolve, 100));
    socket.destroy();

    expect(received).toContain('{"slow":true}');
    const second = received.slice(received.indexOf('HTTP/1.1', 10));
    const response = parseRawResponse(second);
    expect(response.status).toBe(503);
    expect(JSON.parse(response.body)).toEqual({
      code: 'server_unavailable',
      message: "The host's server is stopping. Try again in a moment.",
    });
    expect(response.headers['retry-after']).toBeUndefined();
  });
});

describe('path parameters and query strings', () => {
  async function serveTyped() {
    return serve((app) => {
      app.get(
        '/test/typed/:n',
        {
          schema: {
            params: { type: 'object', required: ['n'], properties: { n: { type: 'integer' } } },
            querystring: {
              type: 'object',
              additionalProperties: false,
              properties: { limit: { type: 'integer' }, ratio: { type: 'number' }, all: { type: 'boolean' }, q: { type: 'string' } },
            },
          },
        },
        async (request) => ({ params: request.params, query: request.query }),
      );
    });
  }

  it('are converted from text to the type the schema declares', async () => {
    const { call } = await serveTyped();
    const response = await call('GET', '/test/typed/7?limit=4&ratio=0.5&all=true&q=12');
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ params: { n: 7 }, query: { limit: 4, ratio: 0.5, all: true, q: '12' } });
  });

  it('are refused with the usual sentence when the text is not that type', async () => {
    const { call } = await serveTyped();
    const cases: Array<[string, string]> = [
      ['/test/typed/7?limit=4.5', '"limit" must be a whole number.'],
      ['/test/typed/7?limit=', '"limit" must be a whole number.'],
      ['/test/typed/7?all=yes', '"all" must be true or false.'],
      ['/test/typed/seven', '"n" must be a whole number.'],
      ['/test/typed/7?foo=1', '"foo" isn\'t an accepted field.'],
    ];
    for (const [path, message] of cases) {
      expect(errorOf(await call('GET', path)), path).toEqual({ status: 400, code: 'invalid_input', message });
    }
  });
});

describe('body charset', () => {
  it('refuses a JSON body that says it is not UTF-8, and accepts UTF-8 or no charset', async () => {
    const { call } = await serve((app) => {
      app.post('/test/charset', async () => ({ ok: true }));
    });
    const post = (contentType: string) => call('POST', '/test/charset', { body: '{}', contentType });
    expect(errorOf(await post('application/json; charset=utf-16'))).toEqual({
      status: 400,
      code: 'invalid_input',
      message: 'Send the request body as UTF-8 JSON.',
    });
    expect((await post('application/json; charset=ISO-8859-1')).status).toBe(400);
    expect((await post('application/json; charset=UTF-8')).status).toBe(200);
    expect((await post('application/json; charset="utf-8"')).status).toBe(200);
    expect((await post('application/json')).status).toBe(200);
  });
});
