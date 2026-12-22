import { defineConfig } from '@playwright/test';

/**
 * Browser tests and screenshots, run in real Chrome against the dev server (mock backend).
 * Chrome's fake camera and microphone stand in for real devices.
 *
 *   npm run e2e            end-to-end tests, PC and phone sizes
 *   npm run screenshots    pictures of the main screens into screenshots/
 */
export default defineConfig({
  testDir: './e2e',
  // Screenshots only run through `npm run screenshots`.
  testIgnore: process.env.SCREENSHOTS ? [] : ['**/screenshots.spec.ts'],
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
  webServer: {
    command: 'npm run dev',
    url: 'http://127.0.0.1:5173/dashboard',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
