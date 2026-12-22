---
name: project-kickoff
description: Start a new app project the spec-driven way - specification, design and mock frontend, risk spike, API contract, stack choice, backlog as GitHub issues, and an agent team (PM, engineer, QA, optional UI designer) with process and documentation rules. Use when the user wants to start, bootstrap or set up a new project, or asks where they are in the kickoff.
---

# Project kickoff

To use in another project, copy this whole folder to `<project>/.claude/skills/project-kickoff/`
(or to `~/.claude/skills/` to have it everywhere), then ask "start the project kickoff" or
run `/project-kickoff`.

A repeatable path from an idea to a backlog that a team of agents can work through. Each
phase ends with something written down and committed, so the next session (or another
agent) doesn't have to guess.

Work through the phases in order. Before each phase, check what already exists in the repo
and skip what's done. Ask the user only for decisions that are genuinely theirs; for
everything else pick a sensible default and say so. Never write production code before
phase 6.

Templates for the documents are in `templates/` next to this file. Copy them into the
project and fill in the placeholders (`<...>`); delete sections that don't apply.

## Phase 1 - Specification

Goal: `_docs/specs.md` that says exactly what to build.

- Brainstorm with the user one question at a time, short answers: who uses it, what
  problem it solves, the main flows, what is out of scope, hard constraints (budget,
  platform, privacy, hosting).
- Write the spec with: goal, user experience per area, constraints, a "Decisions still
  open" list, an "Out of scope" list and a summary table of agreed defaults.
- Commit it.

## Phase 2 - Design and mock frontend (skip for apps without a UI)

Goal: a clickable app the user has approved, running without a backend.

- Optional: a visual design first (e.g. a design canvas), iterated until the user likes
  it.
- Build the frontend in `frontend/`. Every backend call goes through one services layer
  with a complete in-memory mock implementation, so the whole app runs without a server.
  Add tests, including one that fails if code outside the services layer makes network
  calls.
- Let the user click through it and fix what they report before moving on.

## Phase 3 - Prove the riskiest assumption

Goal: the hardest constraint is shown to work before anything is built on it.

- Name the riskiest assumption (connectivity, a third-party API, performance, a device).
- Build the smallest throwaway test for it (a dev-only page, a script), run it with the
  user on real devices if needed, and record the results in the spec.
- If it fails, change the spec now, while it's cheap.

## Phase 4 - API contract

Goal: `openapi.yaml` at the repo root, derived from the frontend's services layer.

- Every endpoint, method, request and response body, error codes, which endpoints need
  authentication. Map each operation to the client method it serves.
- Lint it (e.g. `npx @redocly/cli lint openapi.yaml`).

## Phase 5 - Stack

Goal: `_docs/stack.md` (template: `templates/stack.md`).

- Propose 2-4 options with pros and cons against the spec and the user's skills;
  recommend one. Record the choice and the rejected options with one-line reasons.

## Phase 6 - Backlog and repository

Goal: GitHub issues are the only backlog.

- Write `_docs/tasks.md`: tasks small enough for one session, each understandable on its
  own (`## N. Title`, `Goal:`, `Description:`). Task 1 is an empty project with one
  passing test. Prefer slices: build a part of the backend and connect it to the
  frontend before the next part. Put real-device and risky work where the user can test.
- Before anything is public: remove personal details (home IPs, machine names, emails,
  secrets) from committed files, and set the repo's commit email to the user's GitHub
  noreply address (`git config user.email <id>+<login>@users.noreply.github.com`).
  Add `.gitignore` and `.gitattributes` (`* text=auto eol=lf`).
- Create the repo (`gh repo create ... --source . --push`), create one issue per task in
  order so issue numbers match task numbers, then replace `_docs/tasks.md` with a link
  and a slice table.

## Phase 7 - Agent context and team

Goal: any agent starting a session knows how this project works.

Copy and fill in from `templates/`:

- `AGENTS.md` (commands, rules, document links) and `CLAUDE.md` containing only
  `@AGENTS.md`.
- `_docs/process.md` - labels, roles, lifecycle, documentation map, orchestrator rules.
- `_docs/task-template.md` - Goal, Acceptance criteria, Human checks, Documentation, Out of
  scope, Constraints.
- `_docs/team/pm.md`, `software-engineer.md`, `qa-engineer.md`, and `ui-designer.md` if
  there is a UI.
- For a UI: `_docs/design-system.md` written from the existing code (tokens, components,
  layout, states, accessibility, "Rejected proposals"), and Playwright for browser tests
  and screenshots (`npm run e2e`, `npm run screenshots`).
- `_docs/test-scenario.md` - the end-to-end check a person runs on real devices.
- GitHub labels: `groomed`, `ui`, `needs-human-check`, `design-proposal`. Add `ui` and
  `needs-human-check` to the matching issues.

Commit and push.

## Phase 8 - Run the loop

- "Groom issue #N", "Implement issue #N", "Test issue #N" in separate sessions, or ask the
  main session to orchestrate: it runs PM -> engineer -> QA as subagents, sends FAILs back
  to the engineer, does the docs check, closes and pushes after PASS.
- Stop for the user at `needs-human-check` issues.

## Lessons from earlier projects

- Write down every decision the moment it's made; things said only in chat get lost.
- QA catches real problems: keep it independent from the engineer, and let a wrong
  document count as a FAIL.
- QA needs three verdicts: PASS, FAIL and NEEDS HUMAN CHECK. Agents can't test cameras,
  phones, other networks or installers.
- Order issues with "Blocked by #N" notes; issue numbers can't change.
- Groom several issues in one PM session to share the reading cost. Scale QA depth to
  risk. The full loop costs roughly 150-500k tokens per issue; use a direct
  implementation for small, clear changes.
- If the host is Windows, say so in `AGENTS.md`: no `make`, no bash-only npm scripts.
- When the user corrects an agent, put the correction in a document so it sticks.
