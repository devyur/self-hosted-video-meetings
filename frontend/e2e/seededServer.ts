// Starts the backend's dev-only seeded server (`npm run dev:seeded`, #9) as a child process,
// for the integration test (src/services/http/realServer.test.ts) and the browser tests
// against the real server (real-server.spec.ts). Test support only; not part of the app.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';

export interface SeededRoom {
  /** The `--sets` name, or '' without sets. */
  set: string;
  /** `password`, `open`, `temporary` or `small` (2 people). */
  key: 'password' | 'open' | 'temporary' | 'small';
  name: string;
  type: 'persistent' | 'temporary';
  maxParticipants: number;
  token: string;
  path: string;
  password: string | null;
}

/** The JSON line `npm run dev:seeded` prints. */
export interface SeededInfo {
  kind: 'seeded-dev-server';
  participantUrl: string;
  participantPort: number;
  hostPort: number;
  dataDir: string;
  graceMs: number;
  rooms: SeededRoom[];
}

export interface SeededServer {
  info: SeededInfo;
  room(key: SeededRoom['key'], set?: string): SeededRoom;
  /**
   * Stops the server (database closed, then the temp folder deleted by the script). If it
   * doesn't stop within 10 s, its process tree is killed and the folder deleted here. Safe to
   * call more than once.
   */
  stop(): Promise<void>;
}

export interface SeededOptions {
  /** Default 0: any free port. */
  participantPort?: number;
  hostPort?: number;
  sets?: string[];
}

const BACKEND_DIR = path.resolve(import.meta.dirname, '../../backend');
const START_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 10_000;

export async function startSeededServer(options: SeededOptions = {}): Promise<SeededServer> {
  const sets = options.sets?.length ? ` --sets ${options.sets.join(',')}` : '';
  // One command string with shell: npm is npm.cmd on Windows, which needs a shell.
  const child = spawn(`npm run dev:seeded -- --stdin-stop${sets}`, {
    cwd: BACKEND_DIR,
    shell: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    // On other systems, its own process group, so the whole tree can be killed.
    detached: process.platform !== 'win32',
    windowsHide: true,
    env: {
      ...process.env,
      MEETINGS_PARTICIPANT_PORT: String(options.participantPort ?? 0),
      MEETINGS_HOST_PORT: String(options.hostPort ?? 0),
    },
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  let output = '';
  child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()));

  let info: SeededInfo;
  try {
    info = await new Promise<SeededInfo>((resolve, reject) => {
      let buffer = '';
      const timer = setTimeout(() => reject(new Error(`The seeded server didn't start within ${START_TIMEOUT_MS / 1000} s.\n${output}`)), START_TIMEOUT_MS);
      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        output += text;
        buffer += text;
        let newline: number;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line.startsWith('{')) continue;
          try {
            const parsed = JSON.parse(line) as SeededInfo;
            if (parsed.kind === 'seeded-dev-server') {
              clearTimeout(timer);
              resolve(parsed);
            }
          } catch {
            /* not the JSON line */
          }
        }
      });
      void exited.then(() => {
        clearTimeout(timer);
        reject(new Error(`The seeded server exited before it was ready.\n${output}`));
      });
    });
  } catch (error) {
    killTree(child);
    throw error;
  }

  let stopping: Promise<void> | undefined;
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.stdin?.end();
      const stopped = await Promise.race([
        exited.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), STOP_TIMEOUT_MS)),
      ]);
      if (!stopped) {
        killTree(child);
        await exited;
      }
    }
    // The script deletes it; this is the fallback if it was killed. Never the real data folder:
    // the script only ever uses a new folder under the system temp folder.
    if (existsSync(info.dataDir)) await rm(info.dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };

  return {
    info,
    room(key, set = '') {
      const room = info.rooms.find((r) => r.key === key && r.set === set);
      if (!room) throw new Error(`No seeded room "${key}" in set "${set}"`);
      return room;
    },
    stop: () => (stopping ??= stop()),
  };
}

function killTree(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}
