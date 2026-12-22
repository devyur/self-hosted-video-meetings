# Agent instructions

<One paragraph: what the app is, its parts, where it runs.> Read `_docs/specs.md` for what
it does. Work is tracked in GitHub issues (`gh issue list`).

## Commands

Run from `<folder>/`:

- `<install command>` - install dependencies
- `<dev command>` - run locally
- `<test command>` - the whole suite
- `<single test command>` - one file or folder
- `<typecheck / lint / build commands>`

<Host OS notes, e.g.: The host runs Windows. Commands and scripts must work there; don't
assume `make`, bash tools in npm scripts, or Unix paths.>

## Rules

- Follow `_docs/process.md` for how work moves from issue to done.
- `openapi.yaml` is the contract between frontend and backend. Change it in the same commit
  as any API change.
- <Architecture rules, e.g. "In the frontend, only `src/services` talks to the backend.">
- Don't add a dependency without asking. Libraries named in `_docs/stack.md`, or in a
  groomed issue's constraints, count as approved.
- Never commit real IP addresses, machine names, personal emails or secrets.
- Make focused, regular commits. Explain decisions in the commit message and reference the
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
