# Agent instructions

A self-hosted video-meeting app: a Node.js server on the host's Windows PC, a React frontend,
participants connected over a private Tailscale network. Read `_docs/specs.md` for what it
does. Work is tracked in GitHub issues (`gh issue list`).

## Commands

Run from `frontend/`:

- `npm install` - install dependencies
- `npm run dev` - dev server on http://localhost:5173 (mock backend)
- `npm test` - the whole frontend suite (Vitest)
- `npx vitest run src/features/room` - one folder or file
- `npm run typecheck` - TypeScript check
- `npm run build` - typecheck and production build
- `npm run e2e` - browser tests in real Chrome with a fake camera (starts the dev server)
- `npm run screenshots` - pictures of the main screens at PC and phone sizes, into
  `screenshots/` (`npm run screenshots -- before` for a named set)

Playwright's browser is installed once with `npx playwright install chromium`.

Run from `backend/`:

- `npm install` - install dependencies
- `npm run dev` - run `src/index.ts` directly, re-running it on changes (Ctrl+C stops it)
- `npm test` - the whole backend suite (Vitest, Node environment)
- `npm run typecheck` - TypeScript check
- `npm run build` - compile `src/` to `dist/`; run the result with `node dist/index.js`

The host PC runs Windows. Commands and scripts must work there; don't assume `make`, `bash`
tools in npm scripts, or Unix paths.

## Rules

- Follow `_docs/process.md` for how work moves from issue to done.
- `openapi.yaml` is the contract between frontend and backend. Change it in the same commit
  as any API change, and keep the frontend's services types in step.
- In the frontend, only `src/services` talks to the backend. `boundary.test.ts` enforces it.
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
