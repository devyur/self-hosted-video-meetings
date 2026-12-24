// Dev only: a real server with sample rooms, for trying the frontend against it (#9) and for
// the frontend's integration and browser tests. Run with `npm run dev:seeded`. Not part of the
// build (`tsconfig.build.json` compiles `src/` only) and changes nothing in `src/`.
//
// - Data goes to a new temp folder, never the real data folder; it is deleted on stop.
// - There is no host API yet (#17), so the rooms are created here, through the store.
// - The session grace period is raised to 10 minutes: until the frontend opens the events
//   socket (#10), a session would otherwise end 30 seconds after joining.
//
// Options (after `--`, e.g. `npm run dev:seeded -- --sets pc,phone`):
//   --sets a,b    create the sample rooms once per name, each set's room names ending in
//                 " (a)"; the browser tests use one set per Playwright project
//   --stdin-stop  also stop when stdin closes, so a test that started this script can stop
//                 it cleanly on any OS (Windows has no SIGTERM handler for child processes)
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_HOST_PORT, DEFAULT_PARTICIPANT_PORT, HOST_PORT_VAR, PARTICIPANT_PORT_VAR } from '../src/config.js';
import { startServer, StartError, type RunningServer } from '../src/server.js';
import { checkNewRoom, type NewRoomInput } from '../src/shared/rules.js';
import type { RoomType } from '../src/store/index.js';

/** Raised for this dev server only; the normal server keeps `SESSION_GRACE_MS` (30 s). */
export const DEV_GRACE_MS = 10 * 60_000;

interface SampleRoom extends NewRoomInput {
  /** Stable name for tests to find the room by. */
  key: string;
  type: RoomType;
}

const SAMPLE_ROOMS: SampleRoom[] = [
  { key: 'password', name: 'Family Sunday', type: 'persistent', maxParticipants: 4, password: 'sunday' },
  { key: 'open', name: 'Open room', type: 'persistent', maxParticipants: 4 },
  { key: 'temporary', name: 'Board game night', type: 'temporary', maxParticipants: 6 },
  { key: 'small', name: 'Quick call', type: 'persistent', maxParticipants: 2 },
];

/** Like the server's own port variables, but `0` (any free port) is allowed too. */
function readPort(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const port = /^[0-9]+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(port) || port > 65535) {
    throw new StartError(`${name} must be a whole number from 0 to 65535, but it is "${raw}".`);
  }
  return port;
}

function readSets(argv: string[]): string[] {
  const index = argv.indexOf('--sets');
  if (index === -1) return [''];
  const sets = (argv[index + 1] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (sets.length === 0) throw new StartError('--sets needs a comma-separated list of names, such as --sets pc,phone.');
  return sets;
}

async function seed(server: RunningServer, sets: string[]) {
  const rooms = [];
  for (const set of sets) {
    for (const sample of SAMPLE_ROOMS) {
      const checked = checkNewRoom({ ...sample, name: set ? `${sample.name} (${set})` : sample.name });
      if (!checked.ok) throw new Error(`Sample room "${sample.name}": ${checked.error.message}`);
      const room = await server.store.rooms.create({ ...checked.value, type: sample.type });
      rooms.push({
        set,
        key: sample.key,
        name: room.name,
        type: room.type,
        maxParticipants: room.maxParticipants,
        token: room.joinToken,
        path: `/r/${room.joinToken}`,
        password: sample.password ?? null,
      });
    }
  }
  return rooms;
}

async function main(): Promise<number | undefined> {
  let dataDir: string | undefined;
  let server: RunningServer | undefined;
  try {
    const participantPort = readPort(PARTICIPANT_PORT_VAR, DEFAULT_PARTICIPANT_PORT);
    const hostPort = readPort(HOST_PORT_VAR, DEFAULT_HOST_PORT);
    const sets = readSets(process.argv.slice(2));
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'video-meetings-dev-'));
    server = await startServer({ participantPort, hostPort, dataDir }, { socketTimings: { graceMs: DEV_GRACE_MS } });
    const rooms = await seed(server, sets);

    console.log(`Participant port: ${server.participant.url} (dev server with sample rooms)`);
    console.log(`Host port: ${server.host.url}`);
    console.log(`Data folder (temporary, deleted on stop): ${dataDir}`);
    console.log(`Session grace period raised to ${DEV_GRACE_MS / 60_000} minutes for this dev server only (normally 30 seconds).`);
    console.log('Rooms (open them through the frontend dev server, e.g. http://127.0.0.1:5173/r/<token>):');
    for (const room of rooms) {
      const password = room.password === null ? 'no password' : `password "${room.password}"`;
      console.log(`  ${room.name}: ${room.path} (${room.type}, ${room.maxParticipants} people, ${password})`);
    }
    // One machine-readable line for the tests that start this script.
    console.log(
      JSON.stringify({
        kind: 'seeded-dev-server',
        participantUrl: server.participant.url,
        participantPort: server.participant.port,
        hostPort: server.host.port,
        dataDir,
        graceMs: DEV_GRACE_MS,
        rooms,
      }),
    );
    console.log('Ctrl+C stops the server and deletes the data folder.');
  } catch (error) {
    console.error(error instanceof StartError ? error.message : `The dev server couldn't start: ${String(error)}`);
    await server?.stop().catch(() => undefined);
    if (dataDir) await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    return 1;
  }

  const running = server;
  const folder = dataDir;
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    console.log('Stopping the server...');
    // The database is closed by stop(), before the folder is deleted (Windows locks open files).
    running
      .stop()
      .then(() => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))
      .then(
        () => {
          console.log('Server stopped, data folder deleted');
          process.exit(0);
        },
        (error: unknown) => {
          console.error(`The dev server didn't stop cleanly: ${String(error)}`);
          process.exit(1);
        },
      );
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  if (process.argv.includes('--stdin-stop')) {
    process.stdin.on('end', stop);
    process.stdin.on('close', stop);
    process.stdin.resume();
  }
  return undefined;
}

const exitCode = await main();
if (exitCode !== undefined) process.exitCode = exitCode;
