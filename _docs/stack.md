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
- **`@fastify/websocket`** (which uses `ws`) for the live-events socket,
  `/api/session/events` (#8), registered on the participant app only. Chosen over bare
  `ws` because the upgrade goes through Fastify's routing and hooks: the host port and
  unknown paths get no socket (the usual 404 instead), the stopping and `Host` checks apply
  to upgrades too, and the plugin's `preClose` closes the sockets with the app. `ws` is
  used through it, not imported by the server (the tests use its client to pause reading);
  `@types/ws` is a dev dependency for the types. No compression (`permessage-deflate` is
  off), and messages are limited to 256 KiB (`maxPayload`). Approved by this file's
  "WebSocket plugin or `ws`"; recorded 2026-12-24.
- **tsx** (development only) runs the TypeScript source directly for `npm run dev`, with
  restart on change. Chosen over Node's built-in TypeScript support because that requires
  `.ts` extensions in imports, which would get in the way of sharing code with the frontend
  (#3). Approved 2026-12-22.
- **Shared rules** (#3): the meeting rules (limits, name and chat checks, file names, quotas,
  join tokens, temporary-room timing) live in `backend/src/shared/rules.ts`. The frontend's
  mock imports them by relative path (`../../../../backend/src/shared/rules`); the server
  will import them like any other source file once its endpoints exist (#6 on). Why this way:
  - The backend build, its configs and the `dist/index.js` entry stay as they are; the
    rules are compiled into `dist/shared/` with everything else.
  - No packages, workspaces, path aliases or build steps.
  - One Vitest (the backend's `npm test`) runs the rules' tests.
  - `frontend/vite.config.ts` adds `backend/src/shared` (and nothing else from `backend/`)
    to the dev server's `server.fs.allow`. Vite already serves a file outside `frontend/`
    once an imported module reaches it, so the app loads either way; the entry allows the
    folder explicitly, so a direct `/@fs/...` request for it also works, while the rest of
    `backend/` stays refused.

  Rejected:
  - A root `shared/` folder: the backend build would need `rootDir: ".."`, moving the entry
    to `dist/backend/src/index.js`, and tests there can't find `vitest`.
  - npm workspaces (`@meetings/shared`): a root `package.json` and lockfile change every
    install, and the package would need its own build, since Node won't run `.ts` from
    `node_modules`.
  - A `file:../shared` package: the same `node_modules` problem, plus a link on Windows.
  - TypeScript project references: `composite` and declaration output, which clash with the
    frontend's `noEmit`; the most configuration of all.
- **SQLite** for rooms and settings: one file, `meetings.db`, in the data folder, no database
  server to install. Shared files are stored as ordinary files on disk. Decided in #5:
  - **`node:sqlite`** (`DatabaseSync`), built into Node 24: no native module to install or
    to package into the single executable (#29), and no dependency to approve.
  - Not better-sqlite3: it is a native module. On Windows it needs a prebuilt binary that
    matches the Node version (or Visual Studio build tools), it has to be rebuilt on Node
    upgrades, and a native `.node` file complicates #29. Its advantages (speed, a
    `transaction()` helper) don't matter for a few rooms and one settings row.
  - `node:sqlite` is not yet marked stable by Node (24.19.0 prints no warning for it). That
    is why all SQL and every `node:sqlite` import stay in `backend/src/store/`
    (`store/boundary.test.ts` checks it): if its API changes, one folder changes. Only
    features present in Node 24 are used (`@types/node` is newer).
  - Rollback-journal mode (SQLite's default, not WAL), so while the server is stopped the
    folder holds just `meetings.db`, one file to copy or back up. A 5-second busy timeout
    covers a backup or antivirus program briefly holding the file.
  - The schema version is `PRAGMA user_version`; numbered migrations run on open, each in a
    transaction.
- **Room passwords** are stored only as salted **scrypt** hashes from `node:crypto` (N = 2^15,
  r = 8, p = 1, 16-byte salt; the parameters are stored with each hash so they can be raised
  later). No bcrypt or argon2 package: both would be native dependencies.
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
