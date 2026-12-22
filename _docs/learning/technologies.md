# Technologies in this project - a learning guide

What each technology is, what it does in this app, and a beginner guide to read. Suggested
order: the network part first (it explains *why* the app is built this way), then React
and Node.js, then the rest when curious.

## The big picture

```
 Friend's phone/PC                          Your Windows PC
 ┌──────────────┐    private Tailscale     ┌──────────────────────────────┐
 │ Browser      │ ◄──────network────────►  │ tailscale serve (HTTPS)      │
 │  React app   │   (gets through CGNAT)   │   │                          │
 │  camera/mic  │                          │   ▼                          │
 │  (WebRTC)    │                          │ Node.js server (Fastify)     │
 └──────────────┘                          │  - rooms, chat, files        │
                                           │  - SFU: forwards video       │
                                           │  - SQLite: meetings.db       │
                                           │ Dashboard (only on your PC)  │
                                           └──────────────────────────────┘
```

---

## Part 1 - Getting people connected

### CGNAT (Carrier-Grade NAT)

**What it is:** your internet provider shares one public internet address between many
homes. Your router doesn't own a public address, so "port forwarding" can't work: the
provider's equipment above your router never passes incoming connections to you.

**In this app:** this was the first big problem. Nobody outside can simply reach a server on
your PC. It's why the app needs Tailscale instead of a normal web address.

**Read:** [What is Carrier-Grade NAT](https://whatismyipaddress.com/what-is-carrier-grade-nat)

### Tailscale

**What it is:** a free private network between devices. Each device installs the Tailscale
app and logs in; then they can reach each other as if they were on the same home Wi-Fi,
wherever they are. It works through CGNAT by having both sides connect outwards at the
same moment ("NAT traversal"). If that fails, traffic goes through Tailscale's relay
servers (called DERP), which is slower but works.

**In this app:**
- every participant installs Tailscale and joins your network (or you share your PC to
  their account)
- `tailscale serve` publishes the app at an HTTPS address like
  `my-pc.example-tailnet.ts.net`, with a real certificate, so browsers allow camera access
- `tailscale status` shows whether a connection is "direct" (good) or "relay" (slower).
  That's one of the checks left in issue #22.

**Read:**
- [How NAT traversal works](https://tailscale.com/blog/how-nat-traversal-works/) - long,
  but one of the clearest explanations of networking on the web. Read the first half.
- [How Tailscale works](https://tailscale.com/blog/how-tailscale-works/) - the overview

### WebRTC

**What it is:** the technology built into every modern browser for sending live audio and
video between devices with very low delay. Main ideas:

- **Media tracks:** your camera and microphone, from `getUserMedia`
- **Peer connection:** the live link that carries the tracks
- **Signaling:** before video can flow, the two sides exchange setup messages. An "offer"
  and an "answer" (called SDP) describe the video formats, and "ICE candidates" list
  possible network paths. WebRTC doesn't say how to send these; *we* do, through our
  server.
- **STUN/TURN:** helper servers for finding a path through NAT. We don't need them,
  because Tailscale already gives every device a reachable address.

**In this app:** the test-call page (`frontend/calltest/`) was a small WebRTC experiment,
and it worked on Wi-Fi and phone. The real meeting uses the same technology (issues
#23-#28). The "echo" you heard in testing is a typical WebRTC thing: two devices in one
room pick up each other's speakers.

**Read:**
1. [How WebRTC works](https://bloggeek.me/how-webrtc-works/) - an overview with no code
2. [Getting started with peer connections](https://webrtc.org/getting-started/peer-connections)
   - the official intro, with small code examples
3. [The backend services WebRTC needs](https://web.dev/articles/webrtc-infrastructure) -
   signaling, STUN and TURN explained

### SFU (Selective Forwarding Unit)

**What it is:** one of three ways to run a group video call:

- **Mesh:** everyone sends their video to everyone. Simple, but with 4 people each phone
  uploads 3 copies, which phones and home internet can't keep up with.
- **SFU:** everyone sends one copy to a server, and the server forwards it to the others
  without changing it. Uploads stay at one copy; downloads grow with the number of
  people.
- **MCU:** the server mixes everyone into one picture. Easy for devices, but very heavy for
  the server.

**In this app:** the SFU runs inside the server on your PC. That's why your PC's upload
matters most. Your "3 copies" test checked that your PC can send every participant their
video. Which SFU library to use is issue #23.

**Read:**
- [P2P, SFU and MCU explained](https://www.digitalsamba.com/blog/p2p-sfu-and-mcu-webrtc-architectures-explained)
- [SFU in one page](https://bloggeek.me/webrtcglossary/sfu/)

---

## Part 2 - What the app is built with

### TypeScript

**What it is:** JavaScript with types. You write `name: string`, and the computer checks
before running that you never pass a number where text is expected.

**In this app:** both the frontend and the backend. `npm run typecheck` is the "is
everything consistent?" check. It's also why the shared meeting rules
(`backend/src/shared/rules.ts`) can be used by both the mock and the server.

**Read:** [TypeScript in 5 minutes](https://www.typescriptlang.org/docs/handbook/typescript-in-5-minutes.html)

### React

**What it is:** a library for building screens from **components**: small pieces such as
a button, the chat panel or a video tile. Each component shows what its data says, and
when the data changes, React updates the screen.

**In this app:** everything you see in the browser: the lobby, pre-join, the room, the
chat, the dashboard (`frontend/src/features/`, `frontend/src/components/`). All talking to
the server goes through one folder, `frontend/src/services/`. That's why it could run on
a mock first and switch to the real server later (issues #9-#10).

**Read:** [react.dev/learn](https://react.dev/learn). "Quick Start", then "Thinking in
React".

### Vite

**What it is:** the development tool for the frontend. `npm run dev` starts it, and it
updates the browser instantly when code changes. `npm run build` packs the app into a few
small files for real use.

**In this app:** `npm run dev` on http://localhost:5173. Later (#32) the Node.js server
will serve the built files itself.

**Read:** [Why Vite](https://vite.dev/guide/why)

### Node.js

**What it is:** runs JavaScript outside the browser, on a computer, which is how
JavaScript programs become servers.

**In this app:** the backend in `backend/`. It runs on your PC and listens on two ports:
8443 for participants, and 8444 for your dashboard, which only your PC can reach.

**Read:** [Introduction to Node.js](https://nodejs.org/en/learn/getting-started/introduction-to-nodejs)

### Fastify

**What it is:** a Node.js library for web servers. You tell it "when someone asks for
`GET /api/health`, answer this", and it handles the rest, including checking that incoming
data has the right shape.

**In this app:** both ports of the server. Issue #4 configured it so that every error,
even very odd requests, comes back in the format `openapi.yaml` promises, and never leaks
details such as a room's join link.

**Read:** [Fastify - Getting started](https://fastify.dev/docs/latest/Guides/Getting-Started/)

### SQLite

**What it is:** a complete database stored in **one file**, with no database server to
install or run. It's built into Node.js 24, so it needs no extra install.

**In this app:** `meetings.db` in `%LOCALAPPDATA%\VideoMeetings` holds rooms and settings
(issue #5), so they survive restarts. Room passwords are stored only as "scrypt hashes": a
one-way scramble that can check a password but can't be turned back into it.

**Read:**
- [When to use SQLite](https://www.sqlite.org/whentouse.html)
- For password hashing in general: [Password storage cheat sheet (OWASP)](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)

### OpenAPI (`openapi.yaml`)

**What it is:** a standard format for describing a web API: every address, what to send,
what comes back, and which errors are possible.

**In this app:** the agreement between frontend and backend. The mock follows it, the
server follows it, and if either needs to change, the file changes in the same commit.
That's what makes it possible to build the backend separately and connect it later.

**Read:** [learn.openapis.org](https://learn.openapis.org/), "Introduction" and "Getting
started"

---

## Part 3 - How the work is checked

### Vitest

**What it is:** runs automated tests: small programs that use the code and check the
results ("joining a full room gives `room_full`").

**In this app:** `npm test` in `frontend/` and `backend/`. These produce the "193 passed"
numbers in QA reports.

**Read:** [Vitest - Getting started](https://vitest.dev/guide/)

### Playwright

**What it is:** controls a real browser from a program: clicking, typing, taking
screenshots.

**In this app:**
- `npm run e2e` opens real Chrome with a fake camera and goes through the app like a
  person
- `npm run screenshots` takes pictures at PC and phone sizes. The UI designer uses them,
  as do the before/after design proposals.

**Read:** [Playwright - Installation and first test](https://playwright.dev/docs/intro)

### Git and GitHub

**What it is:**
- **Git** keeps the full history of every change (commits).
- **GitHub** stores it online and adds issues: the backlog the agents work through.

**In this app:** each issue is one task. Commits mention the issue (`#5`), so the history
reads like a log. QA posts its verdict as an issue comment. The repository:
https://github.com/devyur/self-hosted-video-meetings

**Read:** [GitHub - Get started](https://docs.github.com/en/get-started), "Hello World"
first

---

## Words you'll see in reports

| Word | Meaning |
|---|---|
| Port | A numbered "door" on a computer; one program listens on each (8443, 8444, 5173) |
| Loopback / 127.0.0.1 | "This computer only": nothing from outside can connect |
| HTTPS / certificate | Encrypted web traffic. Browsers only allow camera access on HTTPS. |
| Endpoint | One address of the API, e.g. `POST /api/rooms/{joinToken}/join` |
| Mock | A fake backend inside the frontend, used before the real one exists |
| Join token | The random part of a room's link; knowing it lets you reach the room |
| Hash | A one-way scramble of a password |
| Migration | A step that creates or updates the database's tables |
| e2e test | "End to end": a test that uses the app like a person, in a real browser |
| Typecheck | TypeScript checking that all the code fits together |
