# The project-kickoff skill

A reusable version of how this project was set up, so the next project can start faster.

## Where it is

`.claude/skills/project-kickoff/` in this repository:

- `SKILL.md` - the steps Claude follows
- `templates/` - generic copies of the documents: `AGENTS.md`, `process.md`,
  `task-template.md`, `stack.md`, and the role files in `team/` (PM, software engineer, QA
  engineer, UI designer). Anything specific to video meetings is replaced with
  `<placeholders>`.

## How to use it in a new project

1. Copy the whole `project-kickoff` folder into the new project as
   `<new project>/.claude/skills/project-kickoff/`.
   - Or copy it once to `C:\Users\Yurii\.claude\skills\project-kickoff\` to have it in
     every project without copying it again.
2. Open Claude Code in the new project and say "start the project kickoff", or type
   `/project-kickoff`.
3. Claude checks what already exists and starts at the first phase that isn't done, so it
   also works on a project that is half set up.

## The phases

| # | Phase | What you end up with | In this project |
|---|---|---|---|
| 1 | Specification | `_docs/specs.md`: what to build, constraints, open decisions, out of scope | The video-meetings spec |
| 2 | Design and mock frontend | A clickable app on a fake backend that you have approved | The design canvas, then `frontend/` with the mock |
| 3 | Test the riskiest assumption | Proof the hardest part works, results written in the spec | The Tailscale and test-call experiments on the phone |
| 4 | API contract | `openapi.yaml` | `openapi.yaml` |
| 5 | Stack | `_docs/stack.md` with the choice and the rejected options | Node.js + TypeScript, Fastify, SQLite |
| 6 | Backlog and repository | A GitHub repo, with one issue per task and personal details removed | Issues #1-#32 |
| 7 | Agent context and team | `AGENTS.md`, `CLAUDE.md`, process, roles, task template, design system, test scenario, labels | `_docs/` as it is now |
| 8 | Run the loop | PM -> engineer -> QA per issue, stopping for you at human checks | Issues #1-#5 so far |

## Why the order matters

- **Spec first:** everything else is checked against it.
- **Mock frontend before the backend:** you see and change the app while changes are
  cheap. The mock then shows the backend exactly what it must do.
- **Risk test early:** if the risky part fails (for us: reaching a PC behind CGNAT), you
  change the plan before building on it.
- **Contract before the backend:** frontend and backend can't drift apart, because both
  follow one file.
- **Issues before code:** each task is small and understandable on its own, so an agent
  can pick one up without the whole history.
- **Team documents last:** by then there is a real project for them to describe.

## Lessons from this project

These are in the skill too:

- Write every decision down as soon as it's made. Things said only in chat get lost.
- Keep QA independent from the engineer, and count an outdated document as a FAIL. In
  this project QA found real problems in 3 of the first 5 issues.
- QA needs a third verdict, "needs human check": agents can't test cameras, phones, other
  networks or installers.
- Issue numbers can't change, so order them with "Blocked by #N" notes.
- Groom several issues in one PM session. The full loop costs roughly 150-500k tokens per
  issue, so use a direct implementation for small, obvious changes.
- If the computer is Windows, say so in `AGENTS.md` (no `make`, no bash-only scripts).
- When you correct an agent, put the correction in a document so it sticks.

## Improving it

After the next project, add anything new you learned to the "Lessons" section of
`SKILL.md`, and fix templates that needed the same edit every time.
