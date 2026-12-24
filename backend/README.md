# Video meetings: backend

The server that runs on the host's Windows PC: Node.js, TypeScript and Fastify. So far it
starts one process with two HTTP servers, each with a health endpoint, keeps rooms and
host settings in a SQLite file (see "Data folder"), and serves room preview and joining
(see "Rooms: preview and joining"), the session endpoints (see "Sessions") and live events
over a WebSocket (see "Live events") on the participant port; the host API comes in later
issues.

```sh
npm install
npm run dev        # starts the server from src/index.ts, restarting it on changes (Ctrl+C stops it)
npm run dev:seeded # dev only: a server with sample rooms in a temp folder (see "Seeded dev server")
npm test           # unit tests (Vitest, Node environment, src/**/*.test.ts)
npm run typecheck  # tsc --noEmit over source and test files
npm run build      # compiles src/ to dist/
npm start          # runs the built server (dist/index.js); run npm run build first
```

Requires Node.js 24 or newer. All commands work in PowerShell.

## Two ports

Both ports listen on 127.0.0.1 only; the address is fixed in code and can't be changed.
Both serve plain HTTP: HTTPS comes from `tailscale serve`, so 8443 is not TLS.

| Port | Default | Serves | Health check |
| --- | --- | --- | --- |
| Participant | 8443 | meeting app, rooms, session (published with `tailscale serve`) | http://127.0.0.1:8443/api/health |
| Host | 8444 | dashboard and `/api/host` (this PC only, never published) | http://127.0.0.1:8444/api/host/health |

Host endpoints don't exist on the participant port: `/api/host/...` there is a 404, with
the same body as any other unknown path. Spec section 5 "Two network ports" explains why the
split is needed.

On start the server prints:

```
Participant port: http://127.0.0.1:8443 (publish with tailscale serve)
Host port: http://127.0.0.1:8444 (this PC only)
Data folder: C:\Users\<you>\AppData\Local\VideoMeetings
```

Ctrl+C (or SIGTERM) stops both ports and prints `Server stopped`. If stopping takes over
5 seconds, or Ctrl+C is pressed a second time, it exits at once with code 1.

## Configuration

Only environment variables; there is no config file. An empty value counts as unset.

| Variable | Default |
| --- | --- |
| `MEETINGS_PARTICIPANT_PORT` | `8443` |
| `MEETINGS_HOST_PORT` | `8444` |
| `MEETINGS_DATA_DIR` | `%LOCALAPPDATA%\VideoMeetings` on Windows (`<home>\AppData\Local\VideoMeetings` if `LOCALAPPDATA` is unset), `<home>/.local/share/video-meetings` elsewhere |

Ports must be whole numbers from 1 to 65535 and differ from each other. A relative data
folder is resolved against the current folder; the folder is created if missing. In
PowerShell:

```powershell
$env:MEETINGS_PARTICIPANT_PORT = '9443'; $env:MEETINGS_HOST_PORT = '9444'
$env:MEETINGS_DATA_DIR = 'C:\meetings data'
npm run dev
```

A bad value, a port already in use, a data folder that can't be created or a database that
can't be opened stops the start with a message saying what to change, and an exit code of 1.
Nothing is left listening.

## Data folder

The data folder holds `meetings.db`, a SQLite file with the rooms (persistent and temporary,
with their passwords stored only as salted scrypt hashes) and the host settings. Shared files
will be stored next to it (#12). The folder and the file are created on first start; a new
file starts with 50 MB per file, 500 MB per room, 10 GB in total and rooms for 4 people
(`DEFAULT_HOST_SETTINGS` in `src/shared/rules.ts`), which the dashboard can change.

- Stop the server before copying, moving or deleting `meetings.db`. While it runs the file is
  open, Windows won't let it be deleted, and a copy may be taken in the middle of a write.
  While the server is stopped the folder holds just this one file (no `-wal`, `-shm` or
  `-journal` files), so copying it is a complete backup.
- Deleting `meetings.db` resets rooms and settings: the next start creates an empty one with
  the defaults. Every room link stops working.
- Two refusals stop the start, and in both the file is left exactly as it was:
  - `The database file "..." was written by a newer version of this server` - a newer server
    has used this file and changed its layout. Run that newer version again (or restore a
    backup made before it).
  - `The file "..." is not a database this server can read` - the file is damaged or isn't
    a SQLite file at all. Move it away (or restore a backup) and start again; the server
    then creates a new, empty one.

The schema version is kept in the file (`PRAGMA user_version`). On start, any newer schema
steps (`src/store/migrations.ts`) run in order, each in its own transaction, so a failed step
leaves the file at its previous version. Writes wait up to 5 seconds when another program
(a backup tool, an antivirus scan) briefly holds the file.

Only `src/store/` uses the database (`node:sqlite`, built into Node 24; `_docs/stack.md`
says why). `startServer` opens it before listening and returns it as `RunningServer.store`
for the routes to use; `stop()` closes the ports, then the database:

```ts
const room = await server.store.rooms.create({ name, type: 'temporary', maxParticipants: 4, password: null });
server.store.rooms.getByJoinToken(token);          // exact and case-sensitive, or undefined
await server.store.rooms.verifyRoomPassword(room.id, candidate);
server.store.getSettings();                        // HostSettings, plain numbers
```

Input is checked by the shared rules (`checkNewRoom`, `checkHostSettings`) before it reaches
the store; the tables' CHECK constraints are only a safety net and throw plain errors.
Passwords are never trimmed but are Unicode-normalised (NFC), and are never logged or
returned.

Each stored hash carries its scrypt parameters (`scrypt$N$r$p$salt$hash`); new hashes use
N = 2^15, r = 8, p = 1. `verifyPassword` (`src/store/passwords.ts`) accepts stored parameters
only up to N = 2^16, r = 8, p = 2 (`MAX_N`, `MAX_R`, `MAX_P`), so a damaged row can't make a
join's password check run for minutes: anything above is a wrong password, without deriving
a key. If the hash parameters (`SCRYPT_N`, `SCRYPT_R`, `SCRYPT_P`) are ever raised, raise the
caps with them, or rooms stored with the new parameters stop accepting their passwords; a
test checks the caps are at least the current parameters.

## Errors and validation

Every error either port returns is an `openapi.yaml` `Error` body, `{ "code", "message" }`,
with the status the contract gives that code. The only exception is a connection that is
already broken (reset by the client, or closed mid-response): it is closed without an
answer, since nothing can be written. Endpoints never build an error response by
hand: they throw an `ApiError` (`src/errors.ts`), or `unwrap()` a shared-rule result, which
throws one with the rule's code and message unchanged:

```ts
throw new ApiError('not_found');                                  // default message
throw new ApiError('wrong_password', "That password doesn't match.");
throw new ApiError('rate_limited', { retryAfterSeconds: 2.3 });   // Retry-After: 3
const name = unwrap(checkDisplayName(body.displayName));          // 400 invalid_input if blank
```

The code-to-status table is `ERROR_STATUS` in `src/errors.ts` (400 `invalid_input`, 401
`not_in_room`/`unauthorized`, 403 `wrong_password`/`forbidden`, 404 `not_found`, 409
`room_full`, 413 `file_too_large`, 507 `room_storage_full`/`total_storage_full`, 429
`rate_limited`, 503 `server_unavailable`). `rate_limited` always sends `Retry-After` (whole
seconds, rounded up, at least 1; TypeScript requires `retryAfterSeconds`);
`server_unavailable` sends it only when given; no other code ever does.

`createApp` in `src/server.ts` installs the handler (`src/error-handler.ts`) on both ports,
so no route can opt out. Besides thrown `ApiError`s it covers:

- unknown paths and wrong methods: 404 `not_found`, "There is nothing at this address.";
  also paths with a bad percent-encoding (`/%zz`) and path parameters over 1024 characters
  (`MAX_PARAM_LENGTH` in `src/server.ts`; Fastify's default of 100 would treat a long join
  token differently from a short one), which Fastify reports through its `frameworkErrors`
  option. The URL is never echoed;
- requests Node's HTTP parser refuses (a garbage request line, `Content-Length: abc`,
  `Content-Length` together with `Transfer-Encoding`, headers over 16 KiB): 400
  `invalid_input` written straight to the socket by Fastify's `clientErrorHandler`, then
  the connection closes. An HTTP/1.1 request without `Host` gets 400 `invalid_input` too
  (Node's own check, which sends an empty 400, is turned off and done in a hook instead);
- requests on an open connection while the server stops: 503 `server_unavailable`
  (Fastify's own 503 body is turned off with `return503OnClosing: false`);
- bodies that aren't valid JSON, aren't sent as JSON (or name a charset other than UTF-8),
  are over 1 MiB, or fail the route's
  schema: 400 `invalid_input` with one readable sentence naming the field
  (`src/validation.ts`), never Ajv's or Fastify's wording;
- anything else thrown: 500 `server_unavailable`, "Something went wrong on the host's
  server. Try again." The error and its stack go to stderr with the method and the route
  pattern (`POST /api/rooms/:joinToken/join`), never the raw URL, which can contain a join
  token.

**Route schemas check shape, the shared rules check values.** A route's JSON schema lists
required fields, types, enums and `additionalProperties: false`; Ajv is set to neither
convert types (`"4"` is refused for an integer) nor drop unknown fields (they are refused).
Path parameters and query strings are the exception to "never convert": they always arrive
as text, so `coerceTextValues` (`src/validation.ts`) turns `"4"` into 4 when the schema
property says `integer` (likewise `number` and `boolean`) before validation. It handles
top-level properties with a single `type` only; anything it can't convert is left as text
and refused by the schema. Lengths, ranges and trimming are checked by `src/shared/rules.ts` after validation, so the
server and the frontend's mock give the same message for the same input: a 61-character
display name is refused by `checkDisplayName`, not by a `maxLength` in the schema.

## Rooms: preview and joining

Two endpoints on the participant port (#6), as `openapi.yaml` (`getRoomPreview`, `joinRoom`)
and the frontend mock's `join()` describe them. Neither exists on the host port. The code is
in `src/rooms.ts`.

- `GET /api/rooms/{joinToken}`: the pre-join screen's `RoomPreview` (`roomId`, `name`,
  `type`, `participantCount`, `maxParticipants`, `passwordRequired`). It shows how many
  people are in the room, never who.
- `POST /api/rooms/{joinToken}/join`: 201 with `{ sessionToken, session, media }`, sent with
  `Cache-Control: no-store` because it holds a bearer token. `session` is the meeting
  screen's `SessionSnapshot`; chat, files and storage use are empty until #11 and #12.
  `media` comes from `mediaConfig()` (no ICE servers with Tailscale), which #24 replaces.

Join tokens are matched exactly and case-sensitively. The path parameter's schema is plain
text, so a token of the wrong shape (`nope`, `abc-def`, 101 characters) gets the same 404
`not_found` as an unknown one, never a 400: a guess learns nothing about what tokens look
like.

Joining checks, in this order, and answers with the first that fails:

1. the body's shape, 400 `invalid_input` (the route schema; Fastify runs it before the
   handler, so it comes first even for an unknown token);
2. the room exists, 404 `not_found`;
3. the display name, 400 `invalid_input` (`checkDisplayName`: trimmed, 1 to 60 characters);
4. the password, 403 `wrong_password` (missing, empty or wrong; not trimmed, NFC). A room
   without a password ignores any password sent and computes no hash;
5. capacity, 409 `room_full` (`checkRoomCapacity`).

The password comes before capacity so that someone without it can't learn whether the room
is full. The order lives in the endpoint, not in the shared rules, as it does in the mock.
The password check (scrypt, about 100 ms) is the only `await`. After it the room is looked up
again (if it was deleted meanwhile, 404), then the capacity check, clearing the room's
`emptySince` in the store and adding the person happen in one synchronous step, so two
joins racing for the last seat can't both get it. A failed join changes nothing; if the
store write fails, the answer is 500 and nobody is added.

`session.joinUrl` is, for now, built from the address the participant used: the request's
`Host` header, with `https` when `X-Forwarded-Proto` is `https` (as `tailscale serve`
sends) and `http` otherwise. A `Host` that isn't a plain `host[:port]` isn't copied into the
link; the port's own `http://127.0.0.1:<port>` is used instead. It is one function,
`joinUrlFor` in `src/snapshot.ts`, which #21 replaces with the PC's Tailscale address.

**Participants are kept in memory only** (`src/participants.ts`), never in `meetings.db`. A
restart empties every room (rooms themselves stay), and session tokens issued before it
stop working. The registry is `RunningServer.participants`, used by joining, the session
endpoints (#7) and the WebSocket (#8):

```ts
const { participant, sessionToken } = server.participants.add(roomId, { displayName, micOn, camOn });
server.participants.count(roomId);                    // people in the room now
server.participants.list(roomId);                     // in join order (copies)
server.participants.findBySessionToken(token);        // { roomId, participant } or undefined
server.participants.update(token, { micOn: false });  // only the fields given; the copy, or undefined
server.participants.remove(token);                    // out of the room, token ended; { roomId, participant } or undefined
```

Records come back as copies, so changes go through `update` and `remove`. `update` doesn't
validate (names are checked by `checkDisplayName` first) and keeps the person's place in
join order; `remove` ends the token in the same step, and a room whose last person left
keeps no entry (`count` 0, `list` `[]`).

Participant ids are `crypto.randomUUID()`. Session tokens are 32 random bytes from
`node:crypto`, base64url (43 characters), new for every join and unrelated to the room, its
join token or the participant's id. They are returned only in the join response and are
never logged, nor are passwords.

## Sessions

Three endpoints on the participant port (#7), as `openapi.yaml` (`getSession`, `updateSelf`,
`leaveRoom`) and the frontend mock's `MeetingSession` describe them. None exists on the host
port. The code is in `src/session.ts`.

- `GET /api/session`: 200 with the caller's `SessionSnapshot`, sent with
  `Cache-Control: no-store` (it holds the join link and who is in the room).
- `PATCH /api/session/me`: any non-empty subset of `displayName`, `micOn`, `camOn`; 204 with
  no body. Only the fields sent change.
- `DELETE /api/session`: leave; 204 with no body.

The session token from the join response is read from `Authorization: Bearer <token>` only:
the scheme in any case, the token exact and case-sensitive (`findBySessionToken`), nothing
after it. A token in the query string is ignored. `GET` and `PATCH` answer 401
`not_in_room` ("You are no longer in this room.") when there is no header, an empty one,
`Bearer` without a token, another scheme, extra words, an unknown or altered token, one that
has left, one from before a restart, or when the token's room has been deleted from the
store (even while the registry still lists the person). The token is never sent back or
logged; an unexpected error logs only the method and route pattern, as everywhere.

`PATCH` checks, in this order: the token (in the route's `onRequest` hook, before Fastify
reads the body, so without a valid token the answer is 401 even for `not json`), the body's
shape (400 `invalid_input`; `{}` gets 'Send at least one of "displayName", "micOn" or
"camOn".'), then the name with `checkDisplayName` (trimmed, 1 to 60 characters). A refused
request changes nothing, also when a bad name comes with a valid `micOn`. Renaming to
someone else's name, or to one's own, is fine.

The snapshot is built by `buildSessionSnapshot` (`src/snapshot.ts`), the same function the
join response uses, from the room as it is in the store now, the people in it now (join
order, `isSelf` only on the caller) and the host settings now (`storage.limitBytes`,
`maxFileBytes`). Chat, files and storage use stay empty until #11 and #12.

**Leaving always answers 204**, never 401: a missing, malformed, unknown, ended or
pre-restart token changes nothing and writes nothing, since the caller is out of the room
either way and the page-close `keepalive` call can't act on an error. The leave runs in
the route's `onRequest` hook, which answers there, before Fastify reads the body: any
`Content-Type` or body sent with it (an empty JSON body, `not json`, `text/plain`) is
ignored, never a 400. For a token that is found, the lookup, the store write and the
removal run with no `await` between them, the write first (as in joining): if the leaver
is the last person in the room, its `emptySince` is set to the server's clock (`now` from
the start options), then the person is removed and their token ends. If the write fails,
the answer is 500 and the person is still in the room with a working token, so a retry can
leave. Two leaves with the same token at once both get 204, and only one does anything. If
the room was deleted from the store, the leave still removes the person (`setEmptySince`
returning `false` is fine).

The removal itself is `events.endSession` (`src/events.ts`), the same path a session's grace
period takes when it runs out (see "Live events"); a leave also sends `participant-left` to
the others and closes the leaver's socket with 4001. A successful `PATCH` sends
`participant-updated` to everyone in the room.

## Live events

A WebSocket on the participant port (#8), `/api/session/events`, as `openapi.yaml`
(`sessionEvents`, `ClientSocketMessage`, `ServerSocketMessage`, `SessionEvent`) and the
frontend mock's events describe them. It uses `@fastify/websocket` (`ws` underneath; see
`_docs/stack.md`), registered on the participant app only, in its own scope. The code is in
`src/events.ts`: the route, and the hub (`RunningServer.events`) that knows which session
has an authenticated socket and runs the timers.

**Handshake.** `GET /api/session/events` with `Upgrade: websocket` switches protocols
(101). A plain `GET` gets 400 `invalid_input` ("Open this address as a WebSocket."), other
methods the usual 404. The host port has no such route: an upgrade there is never switched,
and a plain request is a 404. An upgrade to any other path or method on the participant port
gets the usual 404 too (a root `onRequest` hook; the plugin alone would switch and then
close it), and the connection is closed after the answer. An upgrade that arrives while the
server stops is never switched (503, or the connection is closed).

The token is never read from the URL, a header or a cookie. The first message must be a
text frame holding exactly `{"type":"auth","token":"<string>"}`, no other fields, within
`SOCKET_AUTH_TIMEOUT_MS` (5 s). The token goes through `participants.findBySessionToken` as
sent: exact, case-sensitive, no trimming. On success the server sends `{"type":"ready"}`,
and nothing before it. Anything else closes the socket and sends nothing:

| Close code | When |
| --- | --- |
| 1001 | the server is stopping |
| 1008 | after `ready`: not JSON, not an object, no or an unknown `type`, a binary frame, a second `auth` |
| 1009 | a message over 256 KiB (`MAX_SOCKET_MESSAGE_BYTES`, `ws`'s `maxPayload`), before or after `ready` |
| 4001 | before `ready`: no message in time, not JSON, binary, not an object, a `type` other than `auth` (`ping` too), no `token`, a non-string token, an extra field, or a token that is unknown, altered, padded, has left, has timed out or is from before a restart. Also the leaver's socket after `DELETE /api/session` |
| 4004 | the token's room was deleted from the store (even while the registry lists the person) |
| 4008 | no `ping` for `SOCKET_PING_TIMEOUT_MS` (60 s), counted from `ready` and reset by each ping only |
| 4009 | the same session authenticated a newer socket |

After `ready`, each `ping` gets one `pong`, in order. `media-offer`, `media-answer`,
`media-candidate` and `media-preference` are accepted and ignored (no answer, no close)
until #24. Nothing a client sends is ever logged: not the token, not the message text, not
the upgrade URL. An unexpected error while handling a message logs the route and the error
only, and the socket is dropped (an abnormal close; the client reconnects).

**Events.** Only sockets that have received `ready` get events, and only about their own
room. Each receiver gets its own copy, with `isSelf` from its point of view
(`toParticipant` in `src/snapshot.ts`, as in the snapshot), in the order the changes
happened. There is no replay: the client calls `GET /api/session` after every `ready`.

- `participant-joined` (the full `Participant`): from the join, in the same synchronous
  step right after the person is added (`events.joined`), to everyone else in the room;
  never to the joiner.
- `participant-updated`: from `PATCH /api/session/me`, after its second token check and
  the registry update (`events.updated`), to everyone in the room, the sender included,
  with the person as they are now (trimmed name). Also when the values didn't change; a
  refused `PATCH` sends nothing.
- `participant-left` (`participantId`): from the removal path below, to everyone left in
  the room.

**One removal path.** `events.endSession(token)` is used by `DELETE /api/session` (in its
`onRequest` hook) and by the grace period's end. With no `await` anywhere: look the token
up, set the room's `emptySince` if this is the last person, `participants.remove` (which
ends the token), send `participant-left` to the others, close the person's socket with
4001. A second call with the same token finds nobody and does nothing, so a leave and a
timeout can't both act. If the `emptySince` write throws, nothing has changed and nothing
was sent: a leave answers 500 (the person keeps a working token and socket); at the grace
end it is logged (without the token) and the grace timer starts again.

**Grace period and reconnecting.** A session's grace timer (`SESSION_GRACE_MS`, 30 s) runs
whenever it has no authenticated socket: from the join until its first `ready`, and from
each time its socket closes for any reason (closed by the client, network drop, 4008, 1008,
1009, dropped as too slow) until a new `ready`. When it runs out, the session ends through
the removal path. Until then the person is still in the room: counted in
`participantCount` and capacity, in others' snapshots, and able to `PATCH` (the others get
`participant-updated`) and `DELETE`. A new socket with the same token within the grace
period gets `ready`, the timer is cancelled, and nobody else hears anything; after it,
`auth` closes 4001 and `GET`/`PATCH` give 401.

**Two sockets.** When a second socket authenticates for a session that already has one, the
older is closed with 4009 and the newer gets `ready` and from then on the events. No event
is sent and no grace timer starts, since the session never lost its socket.

**Slow clients.** If a socket's unsent data (`bufferedAmount`) is over
`MAX_SOCKET_BUFFERED_BYTES` (1 MiB) after a send, the socket is terminated at once (no close
handshake) and its grace timer starts; the client sees an abnormal close and reconnects.
The others keep receiving. Limits on the number of sockets and on message rate come with
#36.

**Stopping.** `stop()` (the participant app's `preClose`) cancels every auth, ping and grace
timer, closes every socket with 1001, terminates those that haven't answered within
`STOP_CLOSE_WAIT_MS` (500 ms), then the ports and the database close. No `participant-left`
is sent, and nothing writes to the store afterwards. Participants are in memory only, so
after a restart an old token's `auth` closes 4001.

`events.closeRoom(roomId, code)` closes every socket of a room with a code; #15 and #17 use
it with 4004 when a room is cleaned up or deleted.

**Timings.** The defaults come from `src/shared/rules.ts` (the frontend's socket client, #10,
will use `SOCKET_PING_INTERVAL_MS`, 20 s). `startServer`'s `socketTimings` option overrides
the server-side ones, so tests run in milliseconds:

```ts
await startServer(config, {
  socketTimings: { authTimeoutMs: 100, pingTimeoutMs: 200, graceMs: 150, maxBufferedBytes: 64 * 1024 },
});
```

## Seeded dev server

`npm run dev:seeded` (`scripts/dev-seeded.ts`, run with `tsx`) is for trying the frontend
against the real server (`VITE_BACKEND=http`, see `frontend/README.md`) and for the
frontend's integration and browser tests. It is dev only: `npm run build` compiles `src/`
only, so it is not in `dist/`, and nothing in `src/` knows about it.

- It starts the server on `MEETINGS_PARTICIPANT_PORT` / `MEETINGS_HOST_PORT` (defaults 8443
  and 8444; `0` means any free port, which tests use) with a new temp data folder,
  never the real one. `MEETINGS_DATA_DIR` is ignored.
- There is no host API yet (#17), so it creates sample rooms itself, through
  `store.rooms.create` and the shared `checkNewRoom`: "Family Sunday" (password `sunday`),
  "Open room" (no password), "Board game night" (temporary) and "Quick call" (2 people).
- It raises the session grace period to 10 minutes (`socketTimings.graceMs`), and says so:
  until the frontend opens the events socket (#10), a session would otherwise end 30 s after
  joining. `npm run dev` and `npm start` keep 30 s.
- It prints the participant URL and each room's `/r/<token>` path and password, then one
  JSON line (`"kind":"seeded-dev-server"`, with the ports, the data folder and the rooms) for
  tests. Tokens are new on every start.
- Ctrl+C stops the server, closes the database and deletes the temp folder.

Options go after `--`: `--sets pc,phone` creates the rooms once per name (names end in
` (pc)`, ` (phone)`; the browser tests use one set per Playwright project), and
`--stdin-stop` also stops it when stdin closes, which is how tests stop it cleanly on
Windows. For example, on free ports in PowerShell:

```powershell
$env:MEETINGS_PARTICIPANT_PORT = '0'; $env:MEETINGS_HOST_PORT = '0'
npm run dev:seeded -- --sets pc,phone
```

## Layout

```
src/
  index.ts        entry point: runs the CLI with the real process (env, console, signals)
  cli.ts          load config, start, print the start lines, handle Ctrl+C / SIGTERM
  config.ts       loadConfig: environment variables to a config (a pure function)
  server.ts       startServer: data folder, store, one Fastify instance per port, stop();
                  createApp sets up errors and validation for both
  rooms.ts        GET /api/rooms/{joinToken} and POST .../join (participant port), mediaConfig
  session.ts      GET /api/session, PATCH /api/session/me, DELETE /api/session (participant
                  port), reading the session token
  events.ts       the WebSocket /api/session/events (participant port) and its hub: auth,
                  ping, events, the removal path (endSession), grace timers, stop
  snapshot.ts     buildSessionSnapshot (the SessionSnapshot for join and GET /api/session),
                  toParticipant (also for events), joinUrlFor
  participants.ts the in-memory participant registry and session tokens
  errors.ts       ApiError, the code-to-status table, default messages, unwrap()
  error-handler.ts  turns every error, unknown path and bad body into an Error response
  validation.ts   Ajv options, the sentences for schema violations, query/param conversion
  store/          the database (meetings.db), the only code that uses node:sqlite:
                  index.ts (openStore), database.ts (open, refusals, migrations),
                  migrations.ts (the schema), rooms.ts, settings.ts, passwords.ts (scrypt);
                  boundary.test.ts checks nothing outside it imports node:sqlite
  shared/         meeting rules (rules.ts), used by the frontend's mock, by store/ (join
                  tokens, default settings) and by the server's endpoints (joining
                  uses checkDisplayName and checkRoomCapacity, renaming
                  checkDisplayName, the WebSocket the socket timings
                  SOCKET_AUTH_TIMEOUT_MS, SOCKET_PING_TIMEOUT_MS and SESSION_GRACE_MS;
                  SOCKET_PING_INTERVAL_MS is the client's):
                  browser-safe, imports nothing outside itself; boundary.test.ts checks
                  that. Its tests run with this folder's npm test
  *.test.ts       tests next to the code they test
  test/           helpers shared by the tests (not built)
scripts/
  dev-seeded.ts   npm run dev:seeded: dev-only server with sample rooms (not built)
tsconfig.json         TypeScript settings, used by typecheck and the editor (src/ and scripts/)
tsconfig.build.json   build settings: only src/, without tests, into dist/
vitest.config.ts      test settings
```

Tests start the server with port 0 (any free port), so they never collide with a running
copy on 8443 and 8444. Each test uses its own temp data folder, and closes every database it
opened before the folder is removed (Windows refuses to delete an open file); the store
tests do it in an `afterEach`, the server, room, session and events tests stop every server
they started in an `afterEach` (so also when a test fails; the events tests close every
socket first), and the CLI tests wait for their child processes to exit. The events tests
use real sockets with millisecond timings from `socketTimings`, never fake timers. This matters beyond a clean temp folder: on Node 24 for Windows,
`fs.rmSync` on a folder still in use can crash the Vitest worker (0xC0000409, seen with a
CJK folder name) instead of failing the test. New tests use ASCII temp folder names; the
store tests already cover non-ASCII paths. The test that sends SIGINT and SIGTERM to a child process is skipped
on Windows, where Node can't send a catchable signal to a child; the shutdown handler itself
is tested on every platform. `build.test.ts` compiles the server with `tsconfig.build.json`
into `node_modules/.cache/build-test/` (git-ignored; `dist/` is left alone) and runs it with
`node`, like `npm start`.

The code is ES modules throughout (`"type": "module"`, `NodeNext` module resolution), so
relative imports in `src/` need the `.js` extension (`import { x } from './rooms.js'`),
which is what Node requires for the compiled output.
