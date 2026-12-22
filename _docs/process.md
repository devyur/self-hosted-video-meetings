# Process

## Tasks

- Tasks are GitHub issues. Work on one at a time.
- An issue is groomed before anyone implements it (it follows `_docs/task-template.md`).
- Read the acceptance criteria before starting and again before finishing.
- Commit regularly, referencing the issue number.

## Labels

- `groomed` - the issue follows the task template and is ready to implement.
- `ui` - the change affects what people see. The UI designer takes part (below).
- `design-proposal` - an optional design improvement from the UI designer, waiting for the
  owner to compare and decide (see "Design proposals").
- `needs-human-check` - some acceptance criteria can only be checked by a person: real
  cameras and phones, Tailscale between networks, the Windows launcher. Agents can't finish
  these issues alone.

## Roles

- PM - grooms a task before anyone implements it, follows `_docs/team/pm.md`
- UI designer - for `ui` issues only: adds UI criteria while grooming, reviews screenshots
  after implementation, follows `_docs/team/ui-designer.md`
- Engineer - implements one groomed task, follows `_docs/team/software-engineer.md`
- QA - checks the result against the acceptance criteria, follows `_docs/team/qa-engineer.md`
- Owner (the person) - reviews groomed issues when they like, runs the human checks, and
  has the final say on scope and design

## Lifecycle

1. Pick the lowest-numbered open issue that isn't blocked and isn't a `design-proposal`. An
   issue is blocked while its body says "Blocked by #N" and issue #N is still open; this is
   how the order is changed, since issue numbers can't be.
2. PM grooms it and adds the `groomed` label. If it has `ui`, the UI designer adds UI criteria.
3. Engineer implements it.
4. For `ui` issues, the UI designer reviews screenshots. Problems go back to step 3.
5. QA verifies it and posts PASS, FAIL or NEEDS HUMAN CHECK.
6. On FAIL, back to step 3 with the QA comment as input.
7. On PASS, the orchestrator does the docs check (below), then closes the issue.
8. On NEEDS HUMAN CHECK, stop and tell the owner which steps to run. Close the issue only
   after the owner reports that they passed; if they didn't, back to step 3.

## Documentation

Documentation is part of the work, not a separate task: a change isn't done until the
documents describing it are true again.

- The PM lists the documents to update in the issue's "Documentation" section.
- The engineer updates them in the same change as the code, plus any other gap they notice.
- QA checks the listed documents were updated and are accurate (for example, that commands
  in them actually work).
- Docs check: after QA's PASS, the orchestrator reads the issue's commits and fixes what spans
  several documents and is easy to miss: status lines, the backlog table, decisions the issue
  settled, follow-up issues created. It commits these as documentation-only changes.

### Documentation map

| When this changes | Update |
| --- | --- |
| Commands, scripts, environment variables, setup steps | `AGENTS.md` (Commands), `backend/README.md` or `frontend/README.md` |
| A rule agents should always follow | `AGENTS.md` (Rules) |
| An endpoint, request, response, error code or socket message | `openapi.yaml` (and the frontend's services types) |
| What the product does, or a decision from "Decisions still open" | `_docs/specs.md` (and remove the item from section 10 when settled) |
| A library, tool or technology choice | `_docs/stack.md` |
| Colours, components, layout or wording rules | `_docs/design-system.md` (owner approval needed) |
| Something a person should check on real devices | `_docs/test-scenario.md` |
| How work is organised, roles, labels | `_docs/process.md`, `_docs/team/` |
| Project status (what's built, what isn't) | root `README.md` (Status) |
| Issue order or new issues | `_docs/tasks.md` (slice table), "Blocked by" notes |

## Orchestrator

When asked to work through the backlog, the main session is the orchestrator. It launches the
PM, UI designer, engineer and QA as subagents, passing each the issue number and its role
file. It doesn't groom, implement or test itself.

- Don't skip grooming.
- The engineer doesn't close the issue; QA doesn't fix code.
- The orchestrator doesn't change code; in the docs check it only edits documentation.
- The orchestrator closes an issue only after QA posts PASS (or the owner confirms a human
  check), then pushes `main` to GitHub. Other roles commit but don't push.
- Stop condition: the next issue has the `needs-human-check` label, or the backlog is empty.
  Don't start a `needs-human-check` issue in an unattended loop; report and wait for the owner.

The full loop costs more time and tokens than a single engineer session. For small, clear
changes, implementing directly and running the tests is fine if the owner asks for that.

## Design proposals

The UI designer may suggest improvements to the approved design (see
`_docs/team/ui-designer.md`). Each one is a GitHub issue labelled `design-proposal` with a
pull request from a `design/<short-name>` branch, showing before and after screenshots.

- Proposals never go straight to `main`. The owner merges the pull request to accept, or
  closes it to reject.
- They aren't part of the backlog loop: the orchestrator skips `design-proposal` issues.

Try it yourself: to see a proposal running next to the current version, run both at once:

```
git worktree add ../meetings-proposal design/<short-name>
cd ../meetings-proposal/frontend
npm install
npx vite --port 5174
```

Open http://localhost:5173 for the current version (run `npm run dev` in this repo's
`frontend/`) and http://localhost:5174 for the proposal. Afterwards, stop it with Ctrl+C and
remove the copy: `git worktree remove ../meetings-proposal`.

## Keeping documents current

When the owner corrects an agent, the correction belongs in a document so it isn't needed
again: commit the current work, then update the relevant file in `_docs/` or `AGENTS.md`.
