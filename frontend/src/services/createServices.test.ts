import { describe, expect, it } from 'vitest';
import { createServices } from '.';

describe('createServices', () => {
  it('uses the mock backend by default', async () => {
    const services = createServices({ VITE_MOCK_LATENCY_MS: '0' } as ImportMetaEnv);
    expect((await services.host.getStatus()).state).toBe('running');
  });

  it('refuses an unknown backend', () => {
    expect(() => createServices({ VITE_BACKEND: 'carrier-pigeon' } as ImportMetaEnv)).toThrow(/Unknown VITE_BACKEND/);
  });
});
