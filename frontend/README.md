# Video meetings: frontend

React, TypeScript and Vite. It runs entirely against a mock backend for now.

```sh
npm install
npm run dev        # http://localhost:5173 opens the host dashboard
npm test           # unit and UI tests (Vitest and Testing Library)
npm run typecheck
npm run build
npm run e2e        # browser tests in real Chrome with a fake camera (Playwright)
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

**Adding the real backend:** write a class that implements `MeetingServices` over HTTP and
a WebSocket (for `MeetingSession.subscribe`), add it to `createServices()` under a new
`VITE_BACKEND` value, and run the same UI tests against it.

## Not built yet

- **Remote video and audio.** Tiles show your own camera; other people show a placeholder
  figure, or their initials with the camera off. WebRTC belongs behind `MeetingSession`.
- **The HTTP implementation**, which needs the server's API.
- **Dashboard protection.** The real server must serve `/dashboard` to the host PC only.

Look and layout (theme, accent, control-bar position, side-panel side) live in
`src/config/ui.ts` and `src/styles/global.css`, using the values from the design canvas.
