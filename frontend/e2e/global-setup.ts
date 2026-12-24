import { startSeededServer } from './seededServer';
import { E2E_BACKEND, SEEDED_ENV } from './realServerPorts';

/**
 * Starts the backend's seeded dev server for real-server.spec.ts, on fixed ports so the
 * second Vite dev server's proxy can point at it (playwright.config.ts). Its rooms are passed
 * to the test workers in an environment variable. One set of rooms per project (pc, phone),
 * so the two never share seats. The returned function stops it after the run, also when
 * tests failed. Skipped for `npm run screenshots`, which doesn't use it.
 */
export default async function globalSetup() {
  if (process.env.SCREENSHOTS) return undefined;
  const server = await startSeededServer({
    participantPort: E2E_BACKEND.participantPort,
    hostPort: E2E_BACKEND.hostPort,
    sets: ['pc', 'phone'],
  });
  process.env[SEEDED_ENV] = JSON.stringify(server.info);
  return () => server.stop();
}
