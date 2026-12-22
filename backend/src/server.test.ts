import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  buildHostApp,
  buildParticipantApp,
  startServer,
  StartError,
  startupLines,
  type RouteInfo,
  type RunningServer,
} from './server.js';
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
  });

  it('each port has its own Fastify instance, and the participant one has no /api/host route', async () => {
    const participantRoutes: RouteInfo[] = [];
    const hostRoutes: RouteInfo[] = [];
    const participantApp = buildParticipantApp({ onRoute: (route) => participantRoutes.push(route) });
    const hostApp = buildHostApp({ onRoute: (route) => hostRoutes.push(route) });
    await Promise.all([participantApp.ready(), hostApp.ready()]);

    expect(participantApp).not.toBe(hostApp);
    expect(participantRoutes.map((route) => route.url)).toContain('/api/health');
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

describe('startupLines', () => {
  it('prints one line per port and the data folder', () => {
    const server: RunningServer = {
      participant: { address: '127.0.0.1', family: 'IPv4', port: 8443, url: 'http://127.0.0.1:8443' },
      host: { address: '127.0.0.1', family: 'IPv4', port: 8444, url: 'http://127.0.0.1:8444' },
      dataDir: 'C:\\Users\\Some One\\AppData\\Local\\VideoMeetings',
      stop: async () => {},
    };
    expect(startupLines(server)).toEqual([
      'Participant port: http://127.0.0.1:8443 (publish with tailscale serve)',
      'Host port: http://127.0.0.1:8444 (this PC only)',
      'Data folder: C:\\Users\\Some One\\AppData\\Local\\VideoMeetings',
    ]);
  });
});
