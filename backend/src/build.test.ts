// The built server (`npm run build`, then `npm start`) in a child process: compiled with
// tsconfig.build.json into a git-ignored folder inside node_modules, so `fastify` still
// resolves from backend/node_modules and dist/ is left alone.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freePort, request } from './test/net.js';

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(backendDir, 'node_modules', '.cache', 'build-test');
const tscScript = path.join(backendDir, 'node_modules', 'typescript', 'bin', 'tsc');

let tempRoot: string;
let child: ChildProcess | undefined;
beforeAll(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), 'meetings-build-test-'));
});
afterAll(async () => {
  if (child && child.exitCode === null) child.kill();
  await rm(tempRoot, { recursive: true, force: true });
});

function run(args: string[], env: Record<string, string> = {}) {
  const proc = spawn(process.execPath, args, {
    cwd: backendDir,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  proc.stdout!.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  proc.stderr!.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const exited = new Promise<number | null>((resolve) => proc.once('exit', (code) => resolve(code)));
  return { proc, stdout: () => stdout, stderr: () => stderr, exited };
}

describe('built server', () => {
  it('compiles, starts with node, prints the three start lines and answers both health checks', async () => {
    await rm(outDir, { recursive: true, force: true });
    const build = run([tscScript, '-p', 'tsconfig.build.json', '--outDir', outDir]);
    expect(await build.exited, build.stdout() + build.stderr()).toBe(0);
    // node_modules ends Node's search for a package.json, so the folder needs its own to be
    // loaded as ES modules, like dist/ is through backend/package.json.
    await mkdir(outDir, { recursive: true });
    await writeFile(path.join(outDir, 'package.json'), '{ "type": "module" }\n');

    const [participantPort, hostPort] = [await freePort(), await freePort()];
    const dataDir = path.join(tempRoot, 'built data');
    const server = run([path.join(outDir, 'index.js')], {
      MEETINGS_PARTICIPANT_PORT: String(participantPort),
      MEETINGS_HOST_PORT: String(hostPort),
      MEETINGS_DATA_DIR: dataDir,
    });
    child = server.proc;

    await vi.waitFor(
      () => {
        if (server.proc.exitCode !== null) throw new Error(`exited early: ${server.stderr()}`);
        expect(server.stdout()).toContain('Data folder:');
      },
      { timeout: 20_000, interval: 100 },
    );
    expect(server.stdout().trim().split(/\r?\n/)).toEqual([
      `Participant port: http://127.0.0.1:${participantPort} (publish with tailscale serve)`,
      `Host port: http://127.0.0.1:${hostPort} (this PC only)`,
      `Data folder: ${dataDir}`,
    ]);

    const participant = await request(participantPort, 'GET', '/api/health');
    expect(participant).toMatchObject({ status: 200, body: '{"status":"ok","port":"participant"}' });
    const host = await request(hostPort, 'GET', '/api/host/health');
    expect(host).toMatchObject({ status: 200, body: '{"status":"ok","port":"host"}' });
    // The error handling is in the build too.
    expect((await request(participantPort, 'GET', '/api/host/health')).body).toBe(
      '{"code":"not_found","message":"There is nothing at this address."}',
    );

    // The store (#5) created the database in the data folder on first start.
    expect(await readdir(dataDir)).toEqual(['meetings.db']);

    server.proc.kill();
    await server.exited;
    child = undefined;
  }, 60_000);
});
