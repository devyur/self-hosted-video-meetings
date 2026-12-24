import type { MeetingServices } from './MeetingServices';
import { HttpRoomsService } from './http';
import { MockBackend } from './mock/MockBackend';

export type { MeetingServices, MeetingSession, RoomsService, HostService } from './MeetingServices';
export * from './types';
export { ServiceError, isServiceError } from './errors';
export { ServicesProvider, useServices } from './ServicesContext';

export type BackendKind = 'mock' | 'http';

/**
 * Builds the services implementation the app runs against, chosen by `VITE_BACKEND`:
 *
 * - `mock` (the default): everything in memory (`mock/MockBackend.ts`);
 * - `http`: rooms and sessions through the real server, same-origin `/api/...` (in
 *   development the Vite dev server proxies `/api` to the participant port). The host
 *   dashboard stays on the mock until the host API exists (#16–#18): it lives on the host
 *   port, which the dev server doesn't proxy.
 */
export function createServices(env: ImportMetaEnv = import.meta.env): MeetingServices {
  const kind = (env.VITE_BACKEND ?? 'mock') as BackendKind;
  const mock = () =>
    new MockBackend({
      latencyMs: Number(env.VITE_MOCK_LATENCY_MS ?? 250),
      simulateActivity: true,
    }).services;
  switch (kind) {
    case 'mock':
      return mock();
    case 'http':
      return { rooms: new HttpRoomsService(), host: mock().host };
    default:
      throw new Error(`Unknown VITE_BACKEND "${String(kind)}". Use "mock" or "http".`);
  }
}
