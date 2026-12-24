# Video meetings: frontend

React, TypeScript and Vite. By default it runs entirely against a mock backend; with
`VITE_BACKEND=http` rooms and sessions go to the real server (see "Try it against the real
server").

```sh
npm install
npm run dev        # http://localhost:5173 opens the host dashboard (mock, unless VITE_BACKEND=http)
npm test           # unit and UI tests (Vitest and Testing Library)
npm run typecheck
npm run build
npm run e2e        # browser tests in real Chrome with a fake camera (Playwright), also
                   # against the real server: starts the backend's seeded dev server too
npm run screenshots  # main screens at PC and phone sizes, into screenshots/
```

Playwright needs its browser once: `npx playwright install chromium`.

## Try it

The dashboard (`/dashboard`) lists the sample rooms. Use **Join** on a row, or open a link directly:

| Room | Link | Password | Notes |
| --- | --- | --- | --- |
| Friday catch-up | `/r/fq8Zr2LkP0xa` | `friday` | 3 people inside; you make it full |
| Family Sunday | `/r/Hm3sV9qTt7Wd` | `sunday` | Empty |
| Quick call | `/r/Qc4nB8yUe1Ko` | none | Already full: shows the "room full" screen |
| Board game night | `/r/Bg7wX2mRp5Js` | none | Temporary, removed 10 minutes after emptying |

The mock keeps everything in memory, so a page reload starts fresh. In the dev build the
other participants take turns speaking and post a chat message now and then.

## Try it against the real server

The backend has no host API yet (#17), so its dev-only seeded server creates sample rooms.
In one PowerShell window:

```powershell
cd backend
npm run dev:seeded
```

It prints each room's `/r/<token>` path and password (tokens are new on every start). In
another:

```powershell
cd frontend
$env:VITE_BACKEND = 'http'
npm run dev
```

Then open `http://127.0.0.1:5173/r/<token>` with a printed path. Preview, join, rename,
mic and camera, and leave go through the real server; chat, files, other people's video and
live updates from others don't yet (see "Not built yet"). The dashboard is still the mock's,
so its rooms and their links don't exist on the real server: use the printed links instead.

The seeded server raises the session grace period to 10 minutes. Against the normal
`npm run dev` or `npm start` in `backend/` (which have no sample rooms anyway), a session
made with `VITE_BACKEND=http` ends 30 s after joining, because the events socket isn't
opened until #10; after that, rename and mic/camera show "You are no longer in this room."
This is an accepted dev-only gap until #10.

## The services layer

Every backend call goes through `src/services`. Components get it from `useServices()` and
never call `fetch` or open sockets themselves; `src/services/boundary.test.ts` fails if
anything outside `src/services` does.

```
src/services/
  MeetingServices.ts   the contract: RoomsService, MeetingSession, HostService
  types.ts             data shapes the server sends and accepts
  errors.ts            ServiceError and its codes (room_full, wrong_password, …)
  index.ts             createServices(): picks the implementation from VITE_BACKEND
  mock/                MockBackend: an in-memory server with the real rules
  http/                the real server over HTTP: HttpRoomsService, HttpSession, HttpClient
  media/               camera and microphone (browser and mock)
```

The mock enforces what the real server must: passwords, room limits, per-file, per-room and
total quotas, safe file names, cleanup of empty temporary rooms, and server stop and
restart (sessions see the connection drop and recover). Its tests in
`mock/MockBackend.test.ts` double as a specification for the real server.

The rules themselves (name and chat limits, file names, quotas, room full, new-room and
settings checks, join tokens, temporary-room timing) aren't written in the mock: it imports
them from `backend/src/shared/rules.ts`, the code the server's endpoints will use too (from
#6 on), so the two can't drift. Change a rule there, not in the mock.

`vite.config.ts` adds that one folder to `server.fs.allow`. Vite's dev server refuses files
outside `frontend/` unless they are allowed or reached through an import, so the app would
load without the entry (the mock's import is enough). The entry allows the folder
explicitly, which also lets a direct `/@fs/...` request for a rules file work before
anything has imported it; the rest of `backend/` stays refused.

### Choosing the backend

`VITE_BACKEND` chooses the implementation: `mock` (the default, also when unset) or `http`.
Anything else stops the app with an error naming both. Set it in `.env.local` (see
`.env.example`) or for one PowerShell session with `$env:VITE_BACKEND = 'http'` before
`npm run dev`.

With `http`, `rooms` (and every `MeetingSession`) is `http/`'s and `host` is still the
mock's `HostService`: the host API (#16–#18) lives on the host port, which the dev server
doesn't proxy. The HTTP code calls `fetch` with same-origin paths (`/api/...`) and has no
base-URL setting; in development `vite.config.ts` forwards `/api` (WebSockets too) to
`http://127.0.0.1:<port>`, where the port is `MEETINGS_PARTICIPANT_PORT` if set and not
empty, else 8443, the backend's own variable and default. The proxy keeps the dev server's
`Host`, so the server builds invite links from the address you opened (`127.0.0.1:5173`, or
the `ts.net` name through `tailscale serve`). Later the server serves the app itself (#32)
and no proxy is needed. With the mock the proxy is unused.

Every failure becomes a `ServiceError`: the server's `Error` body gives the code and
message; anything else (server stopped, the proxy's empty 500/502, a code the UI doesn't
know such as `rate_limited`, an unexpected body, no answer within 15 s) is
`server_unavailable`. The session token stays in the session object's private fields: never
in storage, cookies, URLs or the console.

### How live events plug in (#10)

`HttpSession` has one internal method, `deliver(event)`, that hands a `SessionEvent` to its
subscribers (dropped once the session has left). #10's socket client, in `http/`, gets the
token from `sessionCredentials(session)`, opens `/api/session/events` after the join and
feeds each event through `deliver`; `reconnect()` becomes reopening the socket and catching
up with `GET /api/session`. Until then, a successful rename or mic/camera change is echoed
locally as `participant-updated` for yourself, so your own tile changes; #10 removes that
echo once the server's own event (sent to the sender too) arrives. The UI and the
`MeetingSession` interface don't change.

## Not built yet

- **Remote video and audio.** Tiles show your own camera; other people show a placeholder
  figure, or their initials with the camera off. WebRTC belongs behind `MeetingSession`.
- **Over HTTP** (`VITE_BACKEND=http`), still mock-only or missing: live events from other
  people and reconnecting (#10), chat (#11), uploading (#12) and downloading files (#13),
  and the dashboard (#16–#18). Chat and files say they aren't connected to the server yet.
- **Dashboard protection.** The real server must serve `/dashboard` to the host PC only.

Look and layout (theme, accent, control-bar position, side-panel side) live in
`src/config/ui.ts` and `src/styles/global.css`, using the values from the design canvas.
