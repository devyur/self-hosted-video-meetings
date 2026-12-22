# Video meetings: backend

The server that runs on the host's Windows PC: Node.js, TypeScript and Fastify. So far it
starts one process with two HTTP servers, each with a health endpoint, and keeps rooms and
host settings in a SQLite file (see "Data folder"); the endpoints for rooms, sessions, the
host API and the WebSocket come in later issues.

```sh
npm install
npm run dev        # starts the server from src/index.ts, restarting it on changes (Ctrl+C stops it)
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
  also paths with a bad percent-encoding (`/%zz`) and path parameters over 100 characters,
  which Fastify reports through its `frameworkErrors` option. The URL is never echoed;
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

## Layout

```
src/
  index.ts        entry point: runs the CLI with the real process (env, console, signals)
  cli.ts          load config, start, print the start lines, handle Ctrl+C / SIGTERM
  config.ts       loadConfig: environment variables to a config (a pure function)
  server.ts       startServer: data folder, store, one Fastify instance per port, stop();
                  createApp sets up errors and validation for both
  errors.ts       ApiError, the code-to-status table, default messages, unwrap()
  error-handler.ts  turns every error, unknown path and bad body into an Error response
  validation.ts   Ajv options, the sentences for schema violations, query/param conversion
  store/          the database (meetings.db), the only code that uses node:sqlite:
                  index.ts (openStore), database.ts (open, refusals, migrations),
                  migrations.ts (the schema), rooms.ts, settings.ts, passwords.ts (scrypt);
                  boundary.test.ts checks nothing outside it imports node:sqlite
  shared/         meeting rules (rules.ts), used by the frontend's mock, by store/ (join
                  tokens, default settings) and by the server's endpoints from #6 on:
                  browser-safe, imports nothing outside itself; boundary.test.ts checks
                  that. Its tests run with this folder's npm test
  *.test.ts       tests next to the code they test
  test/           helpers shared by the tests (not built)
tsconfig.json         TypeScript settings, used by typecheck and the editor
tsconfig.build.json   build settings: only src/, without tests, into dist/
vitest.config.ts      test settings
```

Tests start the server with port 0 (any free port), so they never collide with a running
copy on 8443 and 8444. Each test uses its own temp data folder, and closes every database it
opened before the folder is removed (Windows refuses to delete an open file); the store
tests do it in an `afterEach`, and the CLI tests wait for their child processes to exit. The test that sends SIGINT and SIGTERM to a child process is skipped
on Windows, where Node can't send a catchable signal to a child; the shutdown handler itself
is tested on every platform. `build.test.ts` compiles the server with `tsconfig.build.json`
into `node_modules/.cache/build-test/` (git-ignored; `dist/` is left alone) and runs it with
`node`, like `npm start`.

The code is ES modules throughout (`"type": "module"`, `NodeNext` module resolution), so
relative imports in `src/` need the `.js` extension (`import { x } from './rooms.js'`),
which is what Node requires for the compiled output.
