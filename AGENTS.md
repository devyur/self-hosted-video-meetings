# Agent instructions

A self-hosted video-meeting app: a Node.js server on the host's Windows PC, a React frontend,
participants connected over a private Tailscale network. Read `_docs/specs.md` for what it
does. Work is tracked in GitHub issues (`gh issue list`).

## Commands

Run from `frontend/`:

- `npm install` - install dependencies
- `npm run dev` - dev server on http://localhost:5173, with the mock backend unless
  `VITE_BACKEND=http` (then rooms and sessions go through its `/api` proxy to the real server
  on `MEETINGS_PARTICIPANT_PORT`, default 8443; see `frontend/README.md`)
- `npm test` - the whole frontend suite (Vitest)
- `npx vitest run src/features/room` - one folder or file
- `npm run typecheck` - TypeScript check
- `npm run build` - typecheck and production build
- `npm run e2e` - browser tests in real Chrome with a fake camera (starts the dev server,
  and for the real-server spec the backend's seeded dev server plus two `VITE_BACKEND=http`
  dev servers, on ports 18443-18445 and 5183-5184)
- `npm run screenshots` - pictures of the main screens at PC and phone sizes, into
  `screenshots/` (`npm run screenshots -- before` for a named set)

Playwright's browser is installed once with `npx playwright install chromium`.

Run from `backend/`:

- `npm install` - install dependencies
- `npm run dev` - start the server from `src/index.ts`, restarting it on changes (Ctrl+C stops it)
- `npm run dev:seeded` - dev only: a server with sample rooms in a new temp data folder
  (deleted on stop) and a 10-minute session grace period; prints the room links and one JSON
  line for tests. Ports from the variables below, `0` allowed (see `backend/README.md`)
- `npm test` - the whole backend suite (Vitest, Node environment)
- `npm run typecheck` - TypeScript check
- `npm run build` - compile `src/` to `dist/`
- `npm start` - run the built server (`dist/index.js`; run `npm run build` first)

The server listens on 127.0.0.1 only, on two ports. Environment variables (an empty value
counts as unset):

- `MEETINGS_PARTICIPANT_PORT` - participant port, default 8443 (health:
  http://127.0.0.1:8443/api/health)
- `MEETINGS_HOST_PORT` - host port, default 8444 (health: http://127.0.0.1:8444/api/host/health)
- `MEETINGS_DATA_DIR` - data folder, default `%LOCALAPPDATA%\VideoMeetings` on Windows,
  `~/.local/share/video-meetings` elsewhere. It holds `meetings.db`
  (rooms and settings; see `backend/README.md`, "Data folder")

Tests start the server on port 0 (any free port), never on 8443 or 8444, with a temp data
folder, and close every database before deleting it (Windows locks open files).

The host PC runs Windows. Commands and scripts must work there; don't assume `make`, `bash`
tools in npm scripts, or Unix paths.

## Rules

- Follow `_docs/process.md` for how work moves from issue to done.
- `openapi.yaml` is the contract between frontend and backend. Change it in the same commit
  as any API change, and keep the frontend's services types in step.
- In the frontend, only `src/services` talks to the backend. `boundary.test.ts` enforces it.
- Meeting rules (limits, name checks, file names, quotas, join tokens, temporary-room timing,
  socket timings and the session grace period, default host settings) live in
  `backend/src/shared/rules.ts`. The frontend's mock uses them now, the server's store its
  join tokens and default settings, joining a room `checkDisplayName` and
  `checkRoomCapacity`, renaming (`PATCH /api/session/me`) `checkDisplayName`, and the
  WebSocket (`src/events.ts`) the socket timings and grace period; the rest come with later
  endpoints.
  Change them there; never copy them into the mock or the server. Files in that folder
  import nothing from outside it and use no Node-only APIs (`node:` modules, `process`,
  `Buffer`, `require`), since the browser loads them too, and never read the clock (`now` is
  passed in). `backend/src/shared/boundary.test.ts` enforces it.
- Server errors are thrown as `ApiError` (`backend/src/errors.ts`) or come from the shared
  rules (`unwrap()`), never built by hand; route schemas check shape, the shared rules check
  values (see `backend/README.md`, "Errors and validation").
- Only `backend/src/store/` talks to the database (`node:sqlite`, `meetings.db`); other code
  uses the `Store` it returns. Room passwords are stored only as scrypt hashes and are never
  logged or returned.
- Don't add a dependency without asking. Libraries named in `_docs/stack.md`, or in a groomed
  issue's constraints, count as approved.
- Never commit real IP addresses, Tailscale machine or tailnet names, or personal emails. Use
  placeholders such as `my-pc.example-tailnet.ts.net`.
- Make focused, regular commits. Explain decisions in the commit message, and reference the
  issue (`#12`), so history can be read as a log.
- Don't push, close issues, or change labels unless the process says your role does.

## Documents

- `_docs/process.md` - how work is organised, roles, lifecycle
- `_docs/task-template.md` - the shape of a groomed issue
- `_docs/team/` - one file per role; read yours before starting
- `_docs/specs.md` - product specification
- `_docs/stack.md` - technology choices and why
- `_docs/test-scenario.md` - the end-to-end check a person runs on real devices
- For anything touching the UI, read `_docs/design-system.md` first
