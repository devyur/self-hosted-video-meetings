// Entry point: `npm run dev` runs this file directly, `npm start` runs the built dist/index.js.
import os from 'node:os';
import { runCli } from './cli.js';

const exitCode = await runCli({
  source: { env: process.env, platform: process.platform, homedir: os.homedir(), cwd: process.cwd() },
  log: (line) => console.log(line),
  error: (line) => console.error(line),
  exit: (code) => process.exit(code),
  onSignal: (signal, handler) => process.on(signal, handler),
});

// Start failed: nothing is listening, so the process ends by itself with this code.
if (exitCode !== undefined) process.exitCode = exitCode;
