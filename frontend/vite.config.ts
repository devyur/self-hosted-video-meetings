/// <reference types="vitest/config" />
import path from 'node:path';
import { defineConfig, searchForWorkspaceRoot } from 'vite';
import react from '@vitejs/plugin-react';
import { callTestSignaling } from './dev/callTestSignaling';

// The backend's participant port, from the same variable and default as the backend itself
// (an empty value counts as unset). With VITE_BACKEND=http the app calls same-origin /api/...,
// which the dev server forwards there.
const participantPort = process.env.MEETINGS_PARTICIPANT_PORT || '8443';

export default defineConfig({
  plugins: [react(), callTestSignaling()],
  server: {
    // IPv4 loopback, which is where `tailscale serve` forwards to. Without this, Node on
    // Windows may listen only on IPv6 (::1) and Tailscale's requests are refused.
    host: '127.0.0.1',
    // Lets devices on your Tailscale network open the dev server through `tailscale serve`.
    allowedHosts: ['.ts.net'],
    proxy: {
      // Unused with the mock backend (the default). `ws` lets the live-events socket (#10)
      // through with no change here. `changeOrigin` stays off, so the server sees the dev
      // server's Host (127.0.0.1:5173, or the ts.net name through `tailscale serve`) and builds
      // `session.joinUrl` from it. The host port is never proxied.
      '/api': { target: `http://127.0.0.1:${participantPort}`, ws: true, changeOrigin: false },
    },
    fs: {
      // The mock backend imports the meeting rules from ../backend/src/shared (#3). Vite
      // would serve them through that import anyway; this allows the folder explicitly
      // (direct /@fs/ requests too) and nothing else outside frontend/. The first entry
      // keeps Vite's default.
      allow: [searchForWorkspaceRoot(process.cwd()), path.resolve(import.meta.dirname, '../backend/src/shared')],
    },
  },
  test: {
    environment: 'jsdom',
    // Browser tests in e2e/ run with Playwright, not Vitest.
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
    css: false,
  },
});
