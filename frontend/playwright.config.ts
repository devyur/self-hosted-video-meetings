import { defineConfig } from '@playwright/test';
import { E2E_BACKEND, E2E_CLOSED_PORT, E2E_DOWN_PORT, E2E_HTTP_PORT } from './e2e/realServerPorts';

/**
 * Browser tests and screenshots, run in real Chrome against the dev server (mock backend).
 * Chrome's fake camera and microphone stand in for real devices.
 *
 * real-server.spec.ts runs against the real server instead: global-setup.ts starts the
 * backend's seeded dev server (`npm run dev:seeded`) on E2E_BACKEND's ports, and two more
 * Vite dev servers run with VITE_BACKEND=http, one proxying to it and one to a closed port.
 * Environment variables are set in `env` below, not in the commands, so this works in
 * PowerShell and cmd too.
 *
 *   npm run e2e            end-to-end tests, PC and phone sizes
 *   npm run screenshots    pictures of the main screens into screenshots/
 */
export default defineConfig({
  testDir: './e2e',
  // Screenshots only run through `npm run screenshots`.
  testIgnore: process.env.SCREENSHOTS ? [] : ['**/screenshots.spec.ts'],
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:5173',
    permissions: ['camera', 'microphone'],
    launchOptions: {
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    },
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'pc', use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } } },
    {
      name: 'phone',
      use: { browserName: 'chromium', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
    },
  ],
  webServer: [
    {
      command: 'npm run dev',
      url: 'http://127.0.0.1:5173/dashboard',
      // The mock, even if .env.local chooses http (the process environment wins over it).
      env: { VITE_BACKEND: 'mock' },
      reuseExistingServer: true,
      timeout: 60_000,
    },
    // Not needed for `npm run screenshots`, which only uses the mock.
    ...(process.env.SCREENSHOTS ? [] : realServerWebServers()),
  ],
});

function realServerWebServers() {
  return [
    {
      command: `npx vite --port ${E2E_HTTP_PORT} --strictPort --bypass-lock`,
      url: `http://127.0.0.1:${E2E_HTTP_PORT}/dashboard`,
      env: { VITE_BACKEND: 'http', MEETINGS_PARTICIPANT_PORT: String(E2E_BACKEND.participantPort) },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `npx vite --port ${E2E_DOWN_PORT} --strictPort --bypass-lock`,
      url: `http://127.0.0.1:${E2E_DOWN_PORT}/dashboard`,
      env: { VITE_BACKEND: 'http', MEETINGS_PARTICIPANT_PORT: String(E2E_CLOSED_PORT) },
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ];
}
