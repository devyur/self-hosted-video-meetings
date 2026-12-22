# Technology stack

Decided on 2026-12-21. Change it only with the owner's agreement, and record the reason here.

## Frontend (built)

- React 19 with TypeScript, built with Vite.
- Vitest, Testing Library and jsdom for unit and component tests.
- Playwright (Chrome only) for browser tests and design screenshots, using Chrome's fake
  camera and microphone. Development only; not part of the app.
- React Router for pages.
- No UI library: styles are plain CSS with design tokens (`_docs/design-system.md`).

## Backend (to build)

- **Node.js with TypeScript.**
  - Same language as the frontend, so the meeting rules already written for the mock
    backend can be shared with the server and checked by the same tests.
  - Strong WebSocket support, and WebRTC media server (SFU) libraries for Node exist.
  - Runs well on Windows, and can be packaged into a single launcher without a separate
    Node.js installation.
  - The owner can read and review it.
- **Fastify** for HTTP, with a WebSocket plugin or `ws`.
- **tsx** (development only) runs the TypeScript source directly for `npm run dev`, with
  restart on change. Chosen over Node's built-in TypeScript support because that requires
  `.ts` extensions in imports, which would get in the way of sharing code with the frontend
  (#3). Approved 2026-12-22.
- **SQLite** for rooms and settings (`node:sqlite` or better-sqlite3): one file in the data
  folder, no database server to install. Shared files are stored as ordinary files on disk.
- **Media server (SFU):** not chosen yet; issue #23 compares options that run on Windows
  (for example mediasoup).

### Alternatives considered

- **Go** - one small binary, good WebRTC libraries (Pion), but a second language and no
  shared code with the frontend. The runner-up.
- **Python** - familiar and quick to write, but weaker for real-time media on Windows and
  harder to package.
- **.NET** - native to Windows, but heavier and with fewer WebRTC options.

## Connectivity

- **Tailscale**, free personal plan. Participants install it once; the host publishes the
  app with `tailscale serve`. Reasons and test results are in `_docs/specs.md` section 4.
- No domain, public tunnel, STUN or TURN service is needed. Spec section 6 lists what would
  change if a paid or public option is chosen later.

## Not used, on purpose

- Docker, cloud hosting and Postgres: the app is a program on one Windows PC.
- Hosted monitoring (OpenTelemetry, dashboards, alerts): a local log file is enough for a
  single host.
