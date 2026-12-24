import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import {
  buildHostApp,
  buildParticipantApp,
  startServer,
  StartError,
  startupLines,
  type RouteInfo,
  type RunningServer,
} from './server.js';
import type { EventHub } from './events.js';
import { createParticipantRegistry } from './participants.js';
import { DATABASE_FILE_NAME, openStore, type Store } from './store/index.js';
import { freePort, occupyPort, request, tryConnect } from './test/net.js';

let tempRoot: string;
beforeAll(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), 'meetings-server-test-'));
});
afterAll(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

let dirCount = 0;
function dataDir(): string {
  dirCount += 1;
  return path.join(tempRoot, `data ${dirCount}`);
}

/** Servers started by a test; stopped after it even if it fails. */
const running: RunningServer[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((server) => server.stop()));
});

async function start(config: Partial<Parameters<typeof startServer>[0]> = {}) {
  const server = await startServer({
    participantPort: 0,
    hostPort: 0,
    dataDir: dataDir(),
    ...config,
  });
  running.push(server);
  return server;
}

describe('health endpoints', () => {
  it('answer on their own port with exactly the documented body', async () => {
    const server = await start();

    const participant = await request(server.participant.port, 'GET', '/api/health');
    expect(participant.status).toBe(200);
    expect(participant.contentType).toMatch(/^application\/json(;|$)/);
    expect(participant.body).toBe('{"status":"ok","port":"participant"}');

    const host = await request(server.host.port, 'GET', '/api/host/health');
    expect(host.status).toBe(200);
    expect(host.contentType).toMatch(/^application\/json(;|$)/);
    expect(host.body).toBe('{"status":"ok","port":"host"}');
  });
});

describe('port separation', () => {
  const NO_ROUTE_BODY = '{"code":"not_found","message":"There is nothing at this address."}';

  const hostPathsOnParticipantPort: Array<[string, string]> = [
    ['GET', '/api/host/health'],
    ['GET', '/api/host/status'],
    ['POST', '/api/host/login'],
    ['GET', '/api/host'],
    ['GET', '/api/host/'],
    ['GET', '/api/host/health/'],
    ['GET', '/api//host/health'],
    ['GET', '/API/HOST/health'],
    ['GET', '/api/%68ost/health'],
  ];

  it('the participant port answers 404 to every form of a host path', async () => {
    const server = await start();
    for (const [method, rawPath] of hostPathsOnParticipantPort) {
      const response = await request(server.participant.port, method, rawPath);
      expect(response.status, `${method} ${rawPath}`).toBe(404);
      // The same body as any other unknown path, so nothing hints that host routes exist.
      expect(response.body, `${method} ${rawPath}`).toBe(NO_ROUTE_BODY);
    }
    expect((await request(server.participant.port, 'GET', '/no/such/path')).body).toBe(NO_ROUTE_BODY);
  });

  it('the host port answers 404 to participant paths', async () => {
    const server = await start();
    const response = await request(server.host.port, 'GET', '/api/health');
    expect(response.status).toBe(404);
    expect(response.body).toBe(NO_ROUTE_BODY);
    // Neither room endpoint (#6) exists there, even for a real room's token.
    const room = await server.store.rooms.create({ name: 'Book club', type: 'persistent', maxParticipants: 4, password: null });
    for (const [method, rawPath] of [
      ['GET', `/api/rooms/${room.joinToken}`],
      ['POST', `/api/rooms/${room.joinToken}/join`],
    ]) {
      const onHost = await request(server.host.port, method, rawPath);
      expect(onHost.status, rawPath).toBe(404);
      expect(onHost.body, rawPath).toBe(NO_ROUTE_BODY);
    }
  });

  it('each port has its own Fastify instance, and the participant one has no /api/host route', async () => {
    const participantRoutes: RouteInfo[] = [];
    const hostRoutes: RouteInfo[] = [];
    const dir = dataDir();
    await mkdir(dir, { recursive: true });
    const store = openStore({ file: path.join(dir, DATABASE_FILE_NAME) });
    onTestFinished(() => store.close()); // also when the test fails, before the folder is removed
    const participantApp = buildParticipantApp({
      onRoute: (route) => participantRoutes.push(route),
      rooms: { store, participants: createParticipantRegistry() },
    });
    const hostApp = buildHostApp({ onRoute: (route) => hostRoutes.push(route) });
    await Promise.all([participantApp.ready(), hostApp.ready()]);

    expect(participantApp).not.toBe(hostApp);
    const participantUrls = participantRoutes.map((route) => route.url);
    expect(participantUrls).toContain('/api/health');
    // The room routes (#6) are on the participant port, and only there.
    expect(participantUrls).toContain('/api/rooms/:joinToken');
    expect(participantUrls).toContain('/api/rooms/:joinToken/join');
    // So are the session routes (#7).
    expect(participantUrls).toContain('/api/session');
    expect(participantUrls).toContain('/api/session/me');
    // And the live events socket (#8).
    expect(participantUrls).toContain('/api/session/events');
    for (const route of hostRoutes) {
      expect(route.url.startsWith('/api/rooms'), route.url).toBe(false);
      expect(route.url.startsWith('/api/session'), route.url).toBe(false);
    }
    expect(hostRoutes.map((route) => route.url)).toContain('/api/host/health');
    for (const route of participantRoutes) {
      expect(route.url.toLowerCase().startsWith('/api/host'), route.url).toBe(false);
    }
    // printRoutes agrees with what the hook saw.
    expect(participantApp.printRoutes({ commonPrefix: false })).not.toMatch(/host/i);

    await Promise.all([participantApp.close(), hostApp.close()]);
  });
});

describe('listening only on 127.0.0.1', () => {
  it('both servers are bound to 127.0.0.1 over IPv4', async () => {
    const server = await start();
    expect(server.participant).toMatchObject({ address: '127.0.0.1', family: 'IPv4' });
    expect(server.host).toMatchObject({ address: '127.0.0.1', family: 'IPv4' });
    expect(server.participant.url).toBe(`http://127.0.0.1:${server.participant.port}`);
  });

  it('connections to ::1 are refused on both ports', async (context) => {
    const server = await start();
    const results = await Promise.all(
      [server.participant.port, server.host.port].map((port) => tryConnect('::1', port)),
    );
    for (const result of results) expect(result.kind).not.toBe('connected');
    if (results.some((result) => result.kind === 'unreachable')) {
      context.skip('::1 is not reachable on this machine (IPv6 loopback disabled)');
    }
    for (const result of results) expect(result.kind).toBe('refused');
  });

  it('connections to every non-loopback address of this machine are refused on both ports', async (context) => {
    const targets: Array<{ label: string; host: string }> = [];
    for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
      for (const [index, info] of (addresses ?? []).entries()) {
        if (info.internal) continue;
        // Link-local IPv6 addresses need the interface's zone to be reachable.
        const needsZone = info.family === 'IPv6' && info.address.toLowerCase().startsWith('fe80:');
        const host = needsZone && info.scopeid ? `${info.address}%${info.scopeid}` : info.address;
        // Labels name the interface, not the address, so test output never shows real IPs.
        targets.push({ label: `${name} ${info.family} #${index}`, host });
      }
    }
    if (targets.length === 0) {
      console.warn('SKIPPED: this machine has no non-loopback network address to test.');
      context.skip('no non-loopback network address on this machine');
    }

    const server = await start();
    const checks = targets.flatMap((target) =>
      (['participant', 'host'] as const).map(async (portName) => ({
        target,
        portName,
        result: await tryConnect(target.host, server[portName].port, 4000),
      })),
    );
    const results = await Promise.all(checks);

    const connected = results.filter(({ result }) => result.kind === 'connected');
    for (const { target, portName, result } of results) {
      if (result.kind === 'unreachable') {
        console.log(`Skipped ${target.label} (${portName} port): ${result.reason}`);
      }
    }
    expect(connected.map(({ target, portName }) => `${target.label} ${portName}`)).toEqual([]);
    const refused = results.filter(({ result }) => result.kind === 'refused').length;
    console.log(`Refused on ${refused} of ${results.length} address/port pairs.`);
  }, 30_000);
});

describe('start and stop', () => {
  it('creates a missing data folder, including parent folders, with spaces in the path', async () => {
    const dir = path.join(dataDir(), 'nested', 'meetings data');
    const server = await start({ dataDir: dir });
    expect(server.dataDir).toBe(dir);
    expect((await stat(dir)).isDirectory()).toBe(true);
  });

  it('accepts a data folder that already exists', async () => {
    const dir = dataDir();
    await (await start({ dataDir: dir })).stop();
    await start({ dataDir: dir });
  });

  it('fails without listening when the data folder path is an existing file', async () => {
    const file = path.join(tempRoot, 'a file');
    await writeFile(file, 'not a folder');
    const [participantPort, hostPort] = [await freePort(), await freePort()];

    const failure = startServer({ participantPort, hostPort, dataDir: file });
    await expect(failure).rejects.toThrow(StartError);
    await expect(failure).rejects.toThrow(file);
    expect((await tryConnect('127.0.0.1', participantPort)).kind).toBe('refused');
    expect((await tryConnect('127.0.0.1', hostPort)).kind).toBe('refused');
  });

  it('fails without listening when the data folder cannot be created', async () => {
    const file = path.join(tempRoot, 'another file');
    await writeFile(file, 'not a folder');
    const dir = path.join(file, 'data');
    const [participantPort, hostPort] = [await freePort(), await freePort()];

    const failure = startServer({ participantPort, hostPort, dataDir: dir });
    await expect(failure).rejects.toThrow(StartError);
    await expect(failure).rejects.toThrow(dir);
    expect((await tryConnect('127.0.0.1', participantPort)).kind).toBe('refused');
    expect((await tryConnect('127.0.0.1', hostPort)).kind).toBe('refused');
  });

  it('fails when the participant port is in use, naming the port and its variable', async () => {
    const busy = await occupyPort();
    const hostPort = await freePort();
    try {
      const failure = startServer({ participantPort: busy.port, hostPort, dataDir: dataDir() });
      await expect(failure).rejects.toThrow(StartError);
      await expect(failure).rejects.toThrow(String(busy.port));
      await expect(failure).rejects.toThrow('MEETINGS_PARTICIPANT_PORT');
      expect((await tryConnect('127.0.0.1', hostPort)).kind).toBe('refused');
    } finally {
      await busy.close();
    }
  });

  it('fails when the host port is in use, and closes the participant port again', async () => {
    const busy = await occupyPort();
    const participantPort = await freePort();
    try {
      const failure = startServer({ participantPort, hostPort: busy.port, dataDir: dataDir() });
      await expect(failure).rejects.toThrow(StartError);
      await expect(failure).rejects.toThrow(String(busy.port));
      await expect(failure).rejects.toThrow('MEETINGS_HOST_PORT');
      expect((await tryConnect('127.0.0.1', participantPort)).kind).toBe('refused');
    } finally {
      await busy.close();
    }
  });

  it('stop() closes both ports, and the same ports can be used again', async () => {
    const dir = dataDir();
    const first = await start({ dataDir: dir });
    const ports = { participantPort: first.participant.port, hostPort: first.host.port };
    await first.stop();
    await first.stop(); // a second call is harmless

    expect((await tryConnect('127.0.0.1', ports.participantPort)).kind).toBe('refused');
    expect((await tryConnect('127.0.0.1', ports.hostPort)).kind).toBe('refused');

    const second = await start({ ...ports, dataDir: dir });
    expect(second.participant.port).toBe(ports.participantPort);
    expect(second.host.port).toBe(ports.hostPort);
    expect((await request(second.host.port, 'GET', '/api/host/health')).status).toBe(200);
  });

  it('stop() finishes within 5 seconds while a client holds idle keep-alive connections', async () => {
    const server = await start();
    const agent = new http.Agent({ keepAlive: true });
    try {
      await request(server.participant.port, 'GET', '/api/health', agent);
      await request(server.host.port, 'GET', '/api/host/health', agent);
      // Both sockets are now idle in the agent's pool, still open.
      const pooled = Object.values(agent.freeSockets).flat().length;
      expect(pooled).toBe(2);

      const began = Date.now();
      await server.stop();
      expect(Date.now() - began).toBeLessThan(5000);
    } finally {
      agent.destroy();
    }
  });
});

describe('the database (#5)', () => {
  async function expectNothingListening(ports: { participantPort: number; hostPort: number }) {
    expect((await tryConnect('127.0.0.1', ports.participantPort)).kind).toBe('refused');
    expect((await tryConnect('127.0.0.1', ports.hostPort)).kind).toBe('refused');
  }

  it('creates meetings.db in the data folder on first start and gives access to the store', async () => {
    const dir = dataDir();
    const server = await start({ dataDir: dir });
    expect(server.store.file).toBe(path.join(dir, DATABASE_FILE_NAME));
    expect(await readdir(dir)).toEqual([DATABASE_FILE_NAME]);
    expect(server.store.rooms.list()).toEqual([]);
    expect(server.store.getSettings().defaultMaxParticipants).toBe(4);
  });

  it('uses the injected clock for the store', async () => {
    const server = await startServer({ participantPort: 0, hostPort: 0, dataDir: dataDir() }, { now: () => 1234 });
    running.push(server);
    const room = await server.store.rooms.create({ name: 'Clock', type: 'persistent', maxParticipants: 4, password: null });
    expect(room.createdAt).toBe(1234);
  });

  it('stop() closes the database, so the data folder can be removed at once', async () => {
    const dir = dataDir();
    const server = await start({ dataDir: dir });
    await server.store.rooms.create({ name: 'Room', type: 'persistent', maxParticipants: 4, password: null });
    await server.stop();
    expect(() => server.store.rooms.list()).toThrow();
    await rm(dir, { recursive: true }); // EBUSY/EPERM on Windows if the file were still open
    await server.stop(); // still harmless
  });

  it('a room created through the store is there after a restart on the same data folder', async () => {
    const dir = dataDir();
    const first = await start({ dataDir: dir });
    const room = await first.store.rooms.create({ name: 'Family', type: 'persistent', maxParticipants: 6, password: 'pw' });
    await first.stop();

    const second = await start({ dataDir: dir });
    expect(second.store.rooms.getById(room.id)).toEqual(room);
    expect(second.store.rooms.getByJoinToken(room.joinToken)).toEqual(room);
    expect(await second.store.rooms.verifyRoomPassword(room.id, 'pw')).toBe(true);
  });

  const refusals: Array<{ name: string; prepare: (file: string) => Promise<void>; message: RegExp }> = [
    {
      name: 'a file that is not a database',
      prepare: (file) => writeFile(file, 'not a database'),
      message: /is not a database/,
    },
    {
      name: 'a database from a newer version',
      prepare: async (file) => {
        openStore({ file }).close();
        // user_version is the 4-byte big-endian number at offset 60 of SQLite's file header.
        // Written directly, since only src/store/ may use node:sqlite.
        const bytes = await readFile(file);
        bytes.writeUInt32BE(99, 60);
        await writeFile(file, bytes);
      },
      message: /newer version/,
    },
    {
      name: 'a folder where the database file should be',
      prepare: (file) => mkdir(file),
      message: /Couldn't open the database file/,
    },
  ];

  it.each(refusals)('fails with a StartError naming the file, without listening, for $name', async ({ prepare, message }) => {
    const dir = dataDir();
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, DATABASE_FILE_NAME);
    await prepare(file);
    const ports = { participantPort: await freePort(), hostPort: await freePort() };

    const failure = startServer({ ...ports, dataDir: dir });
    await expect(failure).rejects.toThrow(StartError);
    await expect(failure).rejects.toThrow(file);
    await expect(failure).rejects.toThrow(message);
    await expectNothingListening(ports);
    await rm(dir, { recursive: true }); // the failed start left nothing open
  });

  it('closes the database again when a port is busy after it was opened', async () => {
    const busy = await occupyPort();
    const participantPort = await freePort();
    const dir = dataDir();
    try {
      const failure = startServer({ participantPort, hostPort: busy.port, dataDir: dir });
      await expect(failure).rejects.toThrow('MEETINGS_HOST_PORT');
      expect(await readdir(dir)).toEqual([DATABASE_FILE_NAME]);
      await rm(dir, { recursive: true }); // fails on Windows while meetings.db is open
    } finally {
      await busy.close();
    }
  });
});

describe('startupLines', () => {
  it('prints one line per port and the data folder', () => {
    const server: RunningServer = {
      participant: { address: '127.0.0.1', family: 'IPv4', port: 8443, url: 'http://127.0.0.1:8443' },
      host: { address: '127.0.0.1', family: 'IPv4', port: 8444, url: 'http://127.0.0.1:8444' },
      dataDir: 'C:\\Users\\Some One\\AppData\\Local\\VideoMeetings',
      store: {} as Store, // not used here
      participants: createParticipantRegistry(),
      events: {} as EventHub, // not used here
      stop: async () => {},
    };
    expect(startupLines(server)).toEqual([
      'Participant port: http://127.0.0.1:8443 (publish with tailscale serve)',
      'Host port: http://127.0.0.1:8444 (this PC only)',
      'Data folder: C:\\Users\\Some One\\AppData\\Local\\VideoMeetings',
    ]);
  });
});
