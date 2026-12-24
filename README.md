# Self-hosted video meetings

A small video-meeting app that runs on your own Windows PC. Friends join from a browser link
over a private [Tailscale](https://tailscale.com) network, so it works even behind
carrier-grade NAT, with no public server or paid service. Meetings are for 2–4 people, with
chat and file sharing; files stay on the host PC.

## Status

- Design and frontend: done, running on a mock backend (`frontend/`).
- API contract: `openapi.yaml`.
- Backend: server starts on its two ports with health checks; every error follows the
  API contract; meeting rules shared with the frontend's mock; rooms and settings stored in
  SQLite; the participant port answers room preview and join, the session endpoints
  (read the room's state, rename and mic/camera, leave), and sends live room events over
  the WebSocket (who joins, changes and leaves; a dropped session ends after 30 seconds).
  The host API is still to come (`backend/`).
- Frontend and server together: with `VITE_BACKEND=http` the frontend previews, joins,
  renames, turns mic and camera on and off, and leaves through the real server (try it with
  the backend's `npm run dev:seeded`; see `frontend/README.md`). Live events, chat, files and
  the dashboard still use the mock or are to come.

Work is tracked in [GitHub issues](../../issues).

## Where to look

| Path | What it is |
| --- | --- |
| `AGENTS.md` | How AI agents (and people) work on this repo; links the process and roles |
| `_docs/specs.md` | Specification: features, connectivity, architecture, security |
| `openapi.yaml` | The API between the browser app and the host server |
| `frontend/` | React + TypeScript app; see `frontend/README.md` to run it |
| `backend/` | Node.js + TypeScript server (two ports, room preview, join, sessions and live events so far); see `backend/README.md` |

## Run the frontend

```
cd frontend
npm install
npm run dev
```

Then open http://localhost:5173/dashboard.
