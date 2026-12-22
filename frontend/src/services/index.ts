import type { MeetingServices } from './MeetingServices';
import { MockBackend } from './mock/MockBackend';

export type { MeetingServices, MeetingSession, RoomsService, HostService } from './MeetingServices';
export * from './types';
export { ServiceError, isServiceError } from './errors';
export { ServicesProvider, useServices } from './ServicesContext';

export type BackendKind = 'mock';

/**
 * Builds the services implementation the app runs against, chosen by `VITE_BACKEND`.
 * Only the mock exists until the host server's API is built; add the HTTP implementation
 * here and nothing else in the app changes.
 */
export function createServices(env: ImportMetaEnv = import.meta.env): MeetingServices {
  const kind = (env.VITE_BACKEND ?? 'mock') as BackendKind;
  switch (kind) {
    case 'mock': {
      const backend = new MockBackend({
        latencyMs: Number(env.VITE_MOCK_LATENCY_MS ?? 250),
        simulateActivity: true,
      });
      return backend.services;
    }
    default:
      throw new Error(`Unknown VITE_BACKEND "${String(kind)}". Use "mock".`);
  }
}
