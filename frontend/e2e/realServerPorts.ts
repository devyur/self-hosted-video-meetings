/**
 * Ports for the browser tests against the real server (real-server.spec.ts). None is 8443 or
 * 8444 (the backend's defaults), 5173 (`npm run dev`) or 5174 (the design-proposal port in
 * `_docs/process.md`), so they can run next to a normal dev setup.
 */
export const E2E_BACKEND = { participantPort: 18443, hostPort: 18444 } as const;

/** A Vite dev server with VITE_BACKEND=http whose proxy points at E2E_BACKEND. */
export const E2E_HTTP_PORT = 5183;

/** A Vite dev server with VITE_BACKEND=http whose proxy points at a port nothing listens on. */
export const E2E_DOWN_PORT = 5184;
export const E2E_CLOSED_PORT = 18445;

/** Where global-setup.ts puts the seeded server's JSON line for the test workers. */
export const SEEDED_ENV = 'E2E_SEEDED_SERVER';
