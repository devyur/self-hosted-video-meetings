import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createShutdownHandler, runCli, type CliDeps } from './cli.js';
import type { EventHub } from './events.js';
import { createParticipantRegistry } from './participants.js';
import type { RunningServer } from './server.js';
import type { Store } from './store/index.js';
import { freePort, occupyPort, request, tryConnect } from './test/net.js';

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let tempRoot: string;
beforeAll(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), 'meetings-cli-test-'));
});
afterAll(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

function fakeDeps(env: Record<string, string>, start?: CliDeps['start']) {
  const out: string[] = [];
  const err: string[] = [];
  const signals = new Map<string, (signal: NodeJS.Signals) => void>();
  const deps: CliDeps = {
    source: { env, platform: 'linux', homedir: '/home/someone', cwd: '/work' },
    log: (line) => out.push(line),
    error: (line) => err.push(line),
    exit: vi.fn(),
    onSignal: (signal, handler) => signals.set(signal, handler),
    start,
  };
  return { deps, out, err, signals };
}

describe('runCli', () => {
  it('returns 1 with the config error before anything starts', async () => {
    const start = vi.fn();
    const { deps, err } = fakeDeps({ MEETINGS_HOST_PORT: 'abc' }, start);
    expect(await runCli(deps)).toBe(1);
    expect(err.join('\n')).toMatch(/MEETINGS_HOST_PORT.*"abc"/);
    expect(start).not.toHaveBeenCalled();
  });

  it('prints the start lines and installs SIGINT and SIGTERM handlers that call stop()', async () => {
    const stop = vi.fn(async () => {});
    const server: RunningServer = {
      participant: { address: '127.0.0.1', family: 'IPv4', port: 8443, url: 'http://127.0.0.1:8443' },
      host: { address: '127.0.0.1', family: 'IPv4', port: 8444, url: 'http://127.0.0.1:8444' },
      dataDir: '/home/someone/.local/share/video-meetings',
      stop,
      store: {} as Store, // not used here
      participants: createParticipantRegistry(),
      events: {} as EventHub, // not used here
    };
    const start = vi.fn(async () => server);
    const { deps, out, signals } = fakeDeps({}, start);

    expect(await runCli(deps)).toBeUndefined();
    expect(start).toHaveBeenCalledWith({
      participantPort: 8443,
      hostPort: 8444,
      dataDir: '/home/someone/.local/share/video-meetings',
    });
    expect(out).toEqual([
      'Participant port: http://127.0.0.1:8443 (publish with tailscale serve)',
      'Host port: http://127.0.0.1:8444 (this PC only)',
      'Data folder: /home/someone/.local/share/video-meetings',
    ]);
    expect([...signals.keys()].sort()).toEqual(['SIGINT', 'SIGTERM']);
    expect(signals.get('SIGINT')).toBe(signals.get('SIGTERM'));

    signals.get('SIGTERM')!('SIGTERM');
    await vi.waitFor(() => expect(deps.exit).toHaveBeenCalledWith(0));
    expect(stop).toHaveBeenCalledOnce();
    expect(out).toContain('Server stopped');
  });
});

describe('createShutdownHandler', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(stop: () => Promise<void>) {
    const out: string[] = [];
    const err: string[] = [];
    const exit = vi.fn();
    const handler = createShutdownHandler({
      stop,
      log: (line) => out.push(line),
      error: (line) => err.push(line),
      exit,
      timeoutMs: 5000,
    });
    return { handler, out, err, exit };
  }

  it('stops, prints "Server stopped" and exits with 0', async () => {
    const stop = vi.fn(async () => {});
    const { handler, out, exit } = setup(stop);
    handler('SIGINT');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(stop).toHaveBeenCalledOnce();
    expect(out.at(-1)).toBe('Server stopped');
    expect(exit).toHaveBeenCalledOnce();
  });

  it('exits with 1 and says so when stopping takes over 5 seconds', async () => {
    vi.useFakeTimers();
    const { handler, err, exit } = setup(() => new Promise<void>(() => {}));
    handler('SIGINT');
    vi.advanceTimersByTime(4999);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(err.join('\n')).toMatch(/didn't stop within 5 seconds/);
  });

  it('exits at once with 1 on a second signal during shutdown', () => {
    const stop = vi.fn(() => new Promise<void>(() => {}));
    const { handler, err, exit } = setup(stop);
    handler('SIGINT');
    expect(exit).not.toHaveBeenCalled();
    handler('SIGINT');
    expect(exit).toHaveBeenCalledWith(1);
    expect(stop).toHaveBeenCalledOnce();
    expect(err.join('\n')).toMatch(/Second stop request/);
  });

  it('exits with 1 when stop() fails', async () => {
    const { handler, exit } = setup(async () => {
      throw new Error('boom');
    });
    handler('SIGTERM');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  });
});

// The real entry point in a child process, run through tsx like `npm run dev`.

interface Child {
  process: ChildProcess;
  stdout: () => string;
  stderr: () => string;
  exited: Promise<number | null>;
}

const children: ChildProcess[] = [];
afterEach(async () => {
  // Wait for each child to be gone: until then it holds meetings.db open, and Windows won't
  // let afterAll delete the temp folder.
  await Promise.all(
    children.splice(0).map((child) => {
      if (child.exitCode !== null || child.signalCode !== null) return undefined;
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      return exited;
    }),
  );
});

function runEntryPoint(env: Record<string, string>): Child {
  const child = spawn(process.execPath, ['--import', 'tsx', path.join('src', 'index.ts')], {
    cwd: backendDir,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let stdout = '';
  let stderr = '';
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
  return { process: child, stdout: () => stdout, stderr: () => stderr, exited };
}

async function waitForStarted(child: Child): Promise<void> {
  await vi.waitFor(
    () => {
      if (child.process.exitCode !== null) throw new Error(`exited early: ${child.stderr()}`);
      expect(child.stdout()).toContain('Data folder:');
    },
    { timeout: 20_000, interval: 100 },
  );
}

describe('entry point (child process)', () => {
  it('exits with a non-zero code and the config error before anything listens', async () => {
    const child = runEntryPoint({ MEETINGS_PARTICIPANT_PORT: '8443.5' });
    expect(await child.exited).not.toBe(0);
    expect(child.stderr()).toContain('MEETINGS_PARTICIPANT_PORT');
    expect(child.stderr()).toContain('"8443.5"');
    expect(child.stdout()).not.toContain('Participant port:');
  }, 30_000);

  it('exits with a non-zero code when a port is in use, naming the port and the variable', async () => {
    const busy = await occupyPort();
    const participantPort = await freePort();
    try {
      const child = runEntryPoint({
        MEETINGS_PARTICIPANT_PORT: String(participantPort),
        MEETINGS_HOST_PORT: String(busy.port),
        MEETINGS_DATA_DIR: path.join(tempRoot, 'busy port'),
      });
      expect(await child.exited).not.toBe(0);
      expect(child.stderr()).toContain(String(busy.port));
      expect(child.stderr()).toContain('MEETINGS_HOST_PORT');
      expect((await tryConnect('127.0.0.1', participantPort)).kind).toBe('refused');
    } finally {
      await busy.close();
    }
  }, 30_000);

  it('exits with a non-zero code when the participant port is in use, and leaves the host port closed', async () => {
    const busy = await occupyPort();
    const hostPort = await freePort();
    try {
      const child = runEntryPoint({
        MEETINGS_PARTICIPANT_PORT: String(busy.port),
        MEETINGS_HOST_PORT: String(hostPort),
        MEETINGS_DATA_DIR: path.join(tempRoot, 'busy participant port'),
      });
      expect(await child.exited).not.toBe(0);
      expect(child.stderr()).toContain(String(busy.port));
      expect(child.stderr()).toContain('MEETINGS_PARTICIPANT_PORT');
      expect(child.stdout()).not.toContain('Participant port:');
      expect((await tryConnect('127.0.0.1', hostPort)).kind).toBe('refused');
    } finally {
      await busy.close();
    }
  }, 30_000);

  it('exits with 1, naming the path, when MEETINGS_DATA_DIR is an existing file', async () => {
    const file = path.join(tempRoot, 'data dir is a file');
    await writeFile(file, 'not a folder');
    const [participantPort, hostPort] = [await freePort(), await freePort()];
    const child = runEntryPoint({
      MEETINGS_PARTICIPANT_PORT: String(participantPort),
      MEETINGS_HOST_PORT: String(hostPort),
      MEETINGS_DATA_DIR: file,
    });
    expect(await child.exited).toBe(1);
    expect(child.stderr()).toContain(file);
    expect(child.stdout()).not.toContain('Participant port:');
    expect((await tryConnect('127.0.0.1', participantPort)).kind).toBe('refused');
    expect((await tryConnect('127.0.0.1', hostPort)).kind).toBe('refused');
  }, 30_000);

  it('exits with 1, naming the file, when meetings.db is not a database, and leaves it alone', async () => {
    const dataDir = path.join(tempRoot, 'bad database');
    const file = path.join(dataDir, 'meetings.db');
    await mkdir(dataDir, { recursive: true });
    await writeFile(file, 'not a database');
    const [participantPort, hostPort] = [await freePort(), await freePort()];
    const child = runEntryPoint({
      MEETINGS_PARTICIPANT_PORT: String(participantPort),
      MEETINGS_HOST_PORT: String(hostPort),
      MEETINGS_DATA_DIR: dataDir,
    });
    expect(await child.exited).toBe(1);
    expect(child.stderr()).toContain(file);
    expect(child.stderr()).toContain('is not a database');
    expect(child.stdout()).not.toContain('Participant port:');
    expect(await readFile(file, 'utf8')).toBe('not a database');
    expect((await tryConnect('127.0.0.1', participantPort)).kind).toBe('refused');
    expect((await tryConnect('127.0.0.1', hostPort)).kind).toBe('refused');
  }, 30_000);

  it('starts on the configured ports and prints the three start lines', async () => {
    const [participantPort, hostPort] = [await freePort(), await freePort()];
    const dataDir = path.join(tempRoot, 'started data');
    const child = runEntryPoint({
      MEETINGS_PARTICIPANT_PORT: String(participantPort),
      MEETINGS_HOST_PORT: String(hostPort),
      MEETINGS_DATA_DIR: dataDir,
    });
    await waitForStarted(child);
    expect(child.stdout().trim().split(/\r?\n/)).toEqual([
      `Participant port: http://127.0.0.1:${participantPort} (publish with tailscale serve)`,
      `Host port: http://127.0.0.1:${hostPort} (this PC only)`,
      `Data folder: ${dataDir}`,
    ]);
    expect((await request(participantPort, 'GET', '/api/health')).status).toBe(200);
    expect((await request(hostPort, 'GET', '/api/host/health')).status).toBe(200);
  }, 30_000);

  const signalReason =
    "skipped on Windows: Node can't send a catchable SIGINT or SIGTERM to a child process there";
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const name = `${signal} stops both ports, prints "Server stopped" and exits with 0`;
    it.skipIf(process.platform === 'win32')(
      process.platform === 'win32' ? `${name} (${signalReason})` : name,
      async () => {
        const [participantPort, hostPort] = [await freePort(), await freePort()];
        const child = runEntryPoint({
          MEETINGS_PARTICIPANT_PORT: String(participantPort),
          MEETINGS_HOST_PORT: String(hostPort),
          MEETINGS_DATA_DIR: path.join(tempRoot, `signal ${signal}`),
        });
        await waitForStarted(child);
        child.process.kill(signal);
        expect(await child.exited).toBe(0);
        expect(child.stdout()).toContain('Server stopped');
        expect((await tryConnect('127.0.0.1', participantPort)).kind).toBe('refused');
        expect((await tryConnect('127.0.0.1', hostPort)).kind).toBe('refused');
      },
      30_000,
    );
  }
});
