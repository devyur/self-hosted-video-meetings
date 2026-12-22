# Backlog

Work is split into slices: each slice builds part of the backend and connects it to the
frontend before the next slice starts. Tasks are in suggested order; a task may rely on
earlier tasks being done, but its description says what it needs.

References used by many tasks:

- `_docs/specs.md`: what the app does (section 4 for Tailscale, 5 for the two ports, 6 for swappable parts).
- `openapi.yaml`: the API contract every endpoint must match.
- `frontend/`: the finished frontend; all backend calls go through `frontend/src/services`, which has an in-memory mock (`mock/MockBackend.ts`) whose tests describe the expected behaviour.

The backend is Node.js with TypeScript, in a new `backend/` folder.

---

## 1. Set up the backend project

Goal: An empty `backend/` project that builds and runs one passing test.

Description: Create a Node.js + TypeScript project in `backend/` with strict TypeScript settings, Vitest, and npm scripts for `build`, `typecheck`, `test` and `dev`. Add a single trivial test so `npm test` passes, and a short README saying how to run it. No server code yet.

## 2. Start the server on two ports

Goal: The server listens on a participant port and a host port, both on 127.0.0.1 only.

Description: Add a configuration module (ports 8443 and 8444 by default, data folder) and start two HTTP servers (Fastify suggested) bound to 127.0.0.1, each with a health endpoint. Write tests proving that `/api/host/*` routes return 404 on the participant port and that nothing binds to other network addresses. See spec section 5 "Two ports" for why this matters.

## 3. Share the meeting rules between mock and server

Goal: One set of validation rules used by both the frontend mock and the real server.

Description: Move the pure rules in `frontend/src/services/mock/MockBackend.ts` (name and chat length limits, file name sanitising, quota checks, token generation, temporary-room grace period) into a shared module both projects import. Keep all existing frontend tests passing, and add tests for the shared module. Do not change behaviour.

## 4. Error responses and input validation

Goal: Every error the server returns matches the `Error` schema in `openapi.yaml`.

Description: Add a central error type with the `ErrorCode` values from `openapi.yaml`, and a handler that turns it into the right HTTP status and JSON body, including `Retry-After` where the spec gives one. Add request body validation that returns `invalid_input` with a readable message. Cover each code with a test.

## 5. Store rooms and settings in SQLite

Goal: Rooms and host settings survive a server restart.

Description: Add a small data layer on SQLite (`node:sqlite` or better-sqlite3) with tables for rooms and host settings, created automatically on first start in the data folder. Room passwords are stored only as salted hashes (scrypt). Test create, read, delete and restart persistence against a temporary database file.

## 6. Room preview and joining

Goal: `GET /api/rooms/{joinToken}` and `POST /api/rooms/{joinToken}/join` work as specified.

Description: Implement both endpoints on the participant port as described in `openapi.yaml`, including password checks, the `room_full` rule, and issuing participant tokens. Participants are kept in memory. Port the matching cases from the mock's tests so the server behaves the same way.

## 7. Session endpoints

Goal: A joined participant can read the room state, update themselves, and leave.

Description: Implement `GET /api/session`, `PATCH /api/session/me` and `DELETE /api/session`, authorised by the participant token. Leaving frees the seat and a repeated leave succeeds without doing anything. Test each endpoint, including calls with a missing or ended token (`not_in_room`).

## 8. Live events over the WebSocket

Goal: Participants receive room events in real time over `/api/session/events`.

Description: Implement the WebSocket handshake in `openapi.yaml`: token in the first message, `ready`, ping/pong, and the close codes 4001, 4004 and 4008. Broadcast `participant-joined`, `participant-left` and `participant-updated`, and end sessions whose socket stays closed past a short grace period. Test with two simulated clients.

## 9. Frontend: real backend for rooms and sessions

Goal: The frontend can join, rename, change media state and leave using the real server.

Description: Add an HTTP implementation of `MeetingServices` in `frontend/src/services` selected by `VITE_BACKEND=http`, next to the existing mock, covering preview, join, rename, setMedia and leave. Configure the Vite dev server to forward `/api` to the backend. Keep the rule that only `src/services` makes network calls (`boundary.test.ts`).

## 10. Frontend: live events and reconnecting

Goal: The meeting screen updates live and recovers when the connection drops.

Description: Implement `MeetingSession.subscribe` and `reconnect` in the HTTP services using the WebSocket from task 8, including the reconnecting and connection-lost states the UI already shows. After reconnecting, catch up with `GET /api/session`. Test by stopping and restarting the backend during a meeting.

## 11. Chat

Goal: Chat messages work end to end between two browsers.

Description: Implement `POST /api/session/messages` and the `chat-message` event on the server, keeping chat in memory as the spec says, then implement `sendChat` in the frontend HTTP services. Enforce the 1–2000 character limit on the server. Test on the server and by hand with two browser windows.

## 12. File uploads and storage limits

Goal: Participants can upload files to the host PC within the configured limits.

Description: Implement `POST /api/session/files` (multipart) storing files under the data folder with sanitised names, enforcing per-file, per-room and total limits (`file_too_large`, `room_storage_full`, `total_storage_full`) on the server. Send the `file-uploaded` event and connect `uploadFile` with progress in the frontend. Include a test that path traversal in a file name is impossible.

## 13. File downloads and ZIP

Goal: Participants can download single files or all room files as a ZIP.

Description: Implement `GET /api/session/files/{fileId}` and `GET /api/session/files.zip` with the `attachment` and `nosniff` headers from `openapi.yaml`, streaming from disk. Connect `downloadFile` and `downloadAllFiles` in the frontend. Test that a participant cannot download another room's file.

## 14. Rate limits and request size limits

Goal: Password guessing and oversized requests are slowed down or refused.

Description: Add rate limiting on joining and uploads, returning `rate_limited` with `Retry-After`. Because requests arrive from `tailscale serve` on 127.0.0.1, identify clients by the forwarding header Tailscale adds; first confirm which header that is, and trust it only on the participant port. Set sensible body size limits on every endpoint.

## 15. Temporary room cleanup

Goal: Temporary rooms are removed 10 minutes after they become empty, including across restarts.

Description: Add a cleanup job that deletes temporary rooms (and closes any sockets with code 4004) once they have been empty for 10 minutes, as the mock does. After a server restart, the timer continues rather than deleting rooms immediately. Test with an injectable clock.

## 16. Host login

Goal: Only the person at the host PC can open the dashboard.

Description: Implement `POST /api/host/login` on the host port: the launcher creates a one-time code (valid once, 2 minutes), and the dashboard exchanges it for a host token. Refuse host requests whose `Host` or `Origin` header isn't the host port's own address (see the `hostToken` scheme in `openapi.yaml`). Add the login step to the frontend dashboard.

## 17. Host API: status and rooms

Goal: The dashboard shows real server status and manages real rooms.

Description: Implement `GET /api/host/status`, `GET/POST /api/host/rooms` and `DELETE /api/host/rooms/{roomId}` on the host port. Connect the matching `HostService` methods in the frontend HTTP services. Deleting a room disconnects its participants with close code 4004.

## 18. Host API: files, storage and settings

Goal: The dashboard lists and deletes files, shows storage use, and edits limits.

Description: Implement `GET /api/host/files`, `DELETE /api/host/files/{fileId}`, `GET /api/host/storage` and `GET/PUT /api/host/settings` as in `openapi.yaml`, with the rule that the room limit can't exceed the total limit. Connect the matching `HostService` methods in the frontend. Test that file deletion removes the file from disk.

## 19. Local backups

Goal: Shared files can be copied to a backup folder on demand.

Description: Implement `GET/PATCH /api/host/backup` and `POST /api/host/backup/run`, copying room files to the configured local folder or drive and recording the time of the last run. Handle a missing or unwritable folder with a clear error. Connect the dashboard's backup controls.

## 20. Server lifecycle and automatic restart

Goal: The meeting server can be started, stopped and restarted, and comes back after a crash.

Description: Run the meeting server under a small supervisor process that restarts it after a crash and counts crashes per day. Implement `POST /api/host/server/start|stop|restart` so the dashboard (on the host port, run by the supervisor) keeps working while the meeting server is stopped. Test that rooms and files are intact after a restart.

## 21. Tailscale status and publishing

Goal: The host app knows whether Tailscale is ready and publishes the participant port.

Description: Read Tailscale's state from the `tailscale` command-line tool, set up `tailscale serve` for the participant port when it's missing, and fill `tailscale` and `publicAddress` in `GET /api/host/status`. Show the state and a clear fix-it message on the dashboard. Join links must use the Tailscale address.

## 22. Finish the connectivity tests

Goal: Settle the two connectivity questions left open in spec section 4.

Description: Using the dev test call page (`frontend/calltest/`), run a call from mobile data with a good signal while checking `tailscale status` for a direct or relayed path. Then share the host PC with a second Tailscale account (machine sharing) and confirm that account's browser opens the `ts.net` address with a valid certificate. Record results in spec section 4.

## 23. Choose the media server (SFU) library

Goal: Pick an SFU that runs on Windows with Node.js and fits the signaling in `openapi.yaml`.

Description: Compare candidates (for example mediasoup, or a standalone SFU run by the host app) on Windows support, installation, licence and how well they map to the SDP-based `MediaSignal` messages. Build a minimal proof of concept that forwards one browser's video to another through the SFU. Record the decision in spec section 10.

## 24. Media signaling on the server

Goal: Browsers can set up their WebRTC connection to the SFU over the WebSocket.

Description: Implement the `MediaSignal` messages from `openapi.yaml` on the server: `media-offer`/`media-answer` in both directions, candidates, `media-tracks`, and the rule that the client rolls back when both sides offer at once. Add `media` to the join response. Test the message flow with a scripted client.

## 25. Frontend: media connection

Goal: Participants see and hear each other through the SFU.

Description: Add a media connection to the frontend services layer (behind an interface, per spec section 6) that sends the local camera and microphone and receives others' tracks, matched to participants with `media-tracks`. Connect it to the existing participant tiles and device switching. Test by hand with the PC and a phone.

## 26. Video quality preferences and audio priority

Goal: Video adapts to tile size and to weak connections, and audio keeps working.

Description: Send `media-preference` from the frontend (off for hidden video, low for small tiles, high for focus), and make the server honour it. When a connection is poor, keep audio and reduce or pause video, and show a "poor connection" indicator on that participant's tile.

## 27. Real active speaker and connection quality

Goal: Active speaker, sound bars and connection info come from real media, not the mock.

Description: Replace the mock audio levels behind `watchAudioLevels` with levels measured from incoming audio, and send `active-speaker` events from the server. Fill `ConnectionInfo` (quality, latency, packet loss) from WebRTC statistics. Check that the existing UI shows them correctly.

## 28. Media reconnection

Goal: A call recovers on its own after a short network drop.

Description: When the media connection breaks, restart it (a new `media-offer` with an ICE restart) and resubscribe to others' tracks once the WebSocket is back. Test by switching a phone between Wi-Fi and mobile data during a call.

## 29. Windows launcher

Goal: The host starts everything with one click on Windows.

Description: Build a launcher with a tray icon that starts the supervisor, checks Tailscale, and opens the dashboard with a one-time login code (task 16). Add "open dashboard" and "quit" menu items. Package it so it runs without a separate Node.js installation.

## 30. Setup and troubleshooting guide

Goal: A friend can get access and join a meeting without help.

Description: Write a short guide for participants (install Tailscale, accept the host's share, open the link, allow the camera) and one for the host (Tailscale settings, sharing, VPN conflicts such as Windscribe). Include screenshots and the most common problems seen during testing.

## 31. Final test with real devices

Goal: Confirm the whole app works for a real 4-person meeting.

Description: Run the test cases in spec section 11, stage 6, with four devices on different networks, including at least one phone on mobile data. Cover room lifecycle, files, chat, reconnecting, server restarts and the host outage message. Record results and any bugs as new tasks.
