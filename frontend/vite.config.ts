/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { callTestSignaling } from './dev/callTestSignaling';

export default defineConfig({
  plugins: [react(), callTestSignaling()],
  server: {
    // IPv4 loopback, which is where `tailscale serve` forwards to. Without this, Node on
    // Windows may listen only on IPv6 (::1) and Tailscale's requests are refused.
    host: '127.0.0.1',
    // Lets devices on your Tailscale network open the dev server through `tailscale serve`.
    allowedHosts: ['.ts.net'],
  },
  test: {
    environment: 'jsdom',
    // Browser tests in e2e/ run with Playwright, not Vitest.
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
    css: false,
  },
});
