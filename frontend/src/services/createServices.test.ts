import { describe, expect, it } from 'vitest';
import { createServices } from '.';
import { HttpRoomsService } from './http';

describe('createServices', () => {
  it('uses the mock backend by default', async () => {
    const services = createServices({ VITE_MOCK_LATENCY_MS: '0' } as ImportMetaEnv);
    expect(services.rooms).not.toBeInstanceOf(HttpRoomsService);
    expect((await services.host.getStatus()).state).toBe('running');
  });

  it('uses the mock backend for "mock"', async () => {
    const services = createServices({ VITE_BACKEND: 'mock', VITE_MOCK_LATENCY_MS: '0' } as ImportMetaEnv);
    expect((await services.rooms.getPreview('Hm3sV9qTt7Wd')).name).toBe('Family Sunday');
  });

  it('uses the real server for rooms with "http", and the mock for the dashboard', async () => {
    const services = createServices({ VITE_BACKEND: 'http', VITE_MOCK_LATENCY_MS: '0' } as ImportMetaEnv);
    expect(services.rooms).toBeInstanceOf(HttpRoomsService);
    // The host API (#16–#18) is on the host port, which the dev server doesn't proxy.
    expect((await services.host.listRooms()).map((r) => r.name)).toContain('Family Sunday');
  });

  it('refuses an unknown backend, naming both values', () => {
    expect(() => createServices({ VITE_BACKEND: 'carrier-pigeon' } as ImportMetaEnv)).toThrow(
      'Unknown VITE_BACKEND "carrier-pigeon". Use "mock" or "http".',
    );
  });
});
