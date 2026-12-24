# Backlog

The backlog lives in GitHub issues:
https://github.com/devyur/self-hosted-video-meetings/issues

Issue numbers follow the suggested order. Work is split into slices: each slice builds part of
the backend and connects it to the frontend before the next slice starts.

| Issues | Slice |
| --- | --- |
| #1–#8 | Backend foundations: project, two ports, shared rules, errors, storage, joining, sessions, WebSocket |
| #9–#10 | Connect the frontend to the real server |
| #11–#13 | Chat, file upload, file download |
| #14–#15 | Rate limits, temporary room cleanup |
| #16–#21 | Dashboard: host login, rooms, files and settings, backups, restart, Tailscale status |
| #22 | Remaining connectivity tests |
| #23–#28 | Media: SFU choice, signaling, browser connection, quality, active speaker, reconnection |
| #32 | Serve the built frontend from the server (done before #29–#31) |
| #29–#31 | Windows launcher, setup guides, final test |
| #33–#36 | Follow-ups from QA and grooming on #4–#8: refuse unsafe integers in path and query values, test that store writes wait for a locked database, refuse invisible and control characters in display names, limit WebSocket connections and message rate |
