# Self-Hosted Video Meeting App --- Project Specification

**Status:** Scope agreed; connectivity approach chosen and tested (updated 2026-12-22)\
**Target host platform:** Windows desktop\
**Client platform:** Modern desktop and mobile browsers, with the free
Tailscale app installed on each participant's device\
**Initial meeting size:** 2--4 participants, with a configurable limit\
**Core principle:** The user's PC is the host for the application, room
coordination, media forwarding and file storage. Participants reach it
over a private Tailscale network, so nothing is exposed to the public
internet and no paid infrastructure is needed.

------------------------------------------------------------------------

## 1. Product goal

Build a lightweight, self-hosted video-meeting application that the user
can run on a Windows PC. Friends join meetings through a browser link,
without creating an account in the app. Each participant installs the
free Tailscale app once (Windows, macOS, Linux, Android, iOS); after
that, joining is just opening a link.

The initial version should work well for small meetings (typically 2--4
people), while avoiding architectural choices that make future growth or
a later change of connectivity provider difficult (see section 6).

The user's PC hosts the application and stores shared files. Third-party
infrastructure may be used for connectivity only, never for storing
meeting chat or shared files. There should be no mandatory paid
subscription.

## 2. Agreed user experience

### Starting and hosting

-   The user starts the application using a Windows desktop launcher.
-   The launcher opens a browser-based dashboard on the local PC.
-   From the dashboard, the user can start or stop the server and
    create/manage rooms.
-   The user joins a meeting through the same browser interface as
    everyone else.
-   The user has no special in-meeting privileges: all participants have
    equal permissions.
-   The server is available only while the host PC, the server
    application and Tailscale are running.
-   The app should attempt to restart the server automatically after a
    crash or interruption.
-   Automatic launch of the server when Windows starts is **not**
    required in the initial version.
-   The launcher checks that Tailscale is running and connected, and
    shows a clear message if not (see section 4).

### One-time setup for a new participant

-   The host shares their PC with the participant in Tailscale (see
    section 4 for the method).
-   The participant installs the Tailscale app and signs in with an
    existing Google, Microsoft, Apple or similar account. This is a
    Tailscale account, not an account in this app.
-   The host provides a short written guide for these steps (part of
    stage 6).

### Joining a meeting

-   With Tailscale switched on, guests join through a browser link, with
    an optional room password.
-   No registration in the app is required.
-   Anyone with the valid link and password who can reach the host over
    Tailscale can join immediately; there is no waiting room or host
    approval.
-   If the host cannot be reached, the join page (or the browser) should
    make the likely cause clear: Tailscale is off on the device, or the
    host is offline.
-   A pre-join screen provides:
    -   Camera preview.
    -   Camera and microphone selection.
    -   Microphone test.
    -   Camera/microphone enable or disable choices.
    -   Display-name entry.
-   Media is not broadcast until the participant explicitly joins.
-   The pre-join screen shows the participant count, but not participant
    names.
-   The browser remembers the participant's display name; it can be
    changed later.
-   Participants can change their display name during a meeting without
    leaving. No notification is required.
-   A participant whose connection drops keeps their place in the room
    for 30 seconds: the others still see their tile and the seat stays
    taken. If they reconnect within that time, nobody notices. After it,
    they are removed as if they had left, and they rejoin through the
    pre-join screen. This also applies to someone whose browser closes
    or crashes without leaving.

### Rooms

Both temporary and persistent rooms are supported.

**Persistent rooms** - Keep their room configuration and reusable join
link. - Are available whenever the host's PC server is running. - Can be
joined without the user manually activating the room each time.

**Temporary rooms** - Are created for one-off meetings. - Are deleted
after being empty for 10 minutes. - The grace period allows participants
to recover from brief accidental disconnects.

Room configurations and shared files survive server restarts. Chat
history is temporary by default.

### Meeting interface

-   Responsive browser interface for desktop and mobile.
-   Grid layout by default, with the ability to focus on one
    participant.
-   Automatically highlight the current active speaker.
-   Participants can:
    -   Enable/disable their own camera.
    -   Mute/unmute their own microphone.
    -   Change camera, microphone, and speaker/audio-output devices
        during a meeting where the browser supports it.
    -   Locally mute another participant's audio, or change their volume
        from 0% to 200%.
    -   Hide another participant's video locally.
-   Local mute/volume/hide affects only the participant who applies it;
    it does not change what anyone else sees or hears.
-   Audio-only participation is supported. A participant can join with
    the camera off and enable it later.
-   No screen sharing.
-   No meeting recording.

### Chat and notifications

-   Basic text chat only.
-   Each message displays the sender's name and a timestamp.
-   Messages appear in chronological order.
-   No message editing, deletion, reactions, or rich formatting.
-   Shared files are listed in a tab of the chat panel; there is no
    separate Files button.
-   Notifications are visual notices inside the meeting interface only.
    Examples:
    -   A participant joins or leaves.
    -   A new chat message arrives.
    -   A file is uploaded.
-   No desktop or push notifications.

### Participant limits

-   Each room has a configurable maximum participant count.
-   Suggested default: 4 participants.
-   If the room is full, additional participants are rejected with a
    clear explanation.
-   No waiting queue or admission/moderation workflow is required.

## 3. File sharing and storage

-   Participants can upload files to the host PC and download files
    shared in the room.
-   Default maximum individual file size: **50 MB**, configurable.
-   Files persist until the user manually deletes them from the server
    dashboard.
-   Participants can upload and download, but cannot delete files.
-   Users can download files individually or download all room files
    together as a ZIP archive.
-   Storage limits are configurable at two levels:
    -   Maximum storage per room: default **500 MB**.
    -   Maximum total storage across the application: default
        **10 GB**.
-   The defaults (50 MB per file, 500 MB per room, 10 GB in total)
    are what a new server starts with; the host can change them in the
    dashboard (settled in #5).
-   The dashboard should show storage usage.
-   Optional local backups can copy shared files to another folder or
    drive.
-   No cloud file storage or cloud backup is required.

## 4. Connectivity

### The constraint

The host's internet connection is behind carrier-grade NAT (CGNAT):

-   The router's WAN IPv4 address (for example `100.102.x.x`) was within the
    shared CGNAT range `100.64.0.0/10`.
-   The externally observed IPv4 address was a different, shared
    public address.
-   The PC has an ordinary private Wi-Fi address (`192.168.x.x`).

Ordinary router port forwarding cannot make the host reachable over
IPv4, and router settings alone cannot remove the ISP-level restriction.

### Decision: a private Tailscale network

Every participant's device and the host PC join the same private
Tailscale network. Tailscale connects devices through CGNAT by finding a
direct path where possible, and falls back to its own relay servers
otherwise. It encrypts all traffic between devices.

-   **Address:** the host app is published inside the Tailscale network
    with `tailscale serve`, which gives the PC a stable private HTTPS
    address of the form `https://<pc-name>.<tailnet>.ts.net`, with a
    valid certificate. HTTPS is what lets browsers use the camera and
    microphone.
-   **Who can reach it:** only devices in, or shared into, the host's
    Tailscale network. The app is not reachable from the public
    internet. Tailscale Funnel (public exposure) is not used.
-   **Signaling, API, chat and files** all go to the PC over this one
    address.
-   **Media** also goes to the PC over Tailscale, through a media
    forwarding server (SFU) on the PC (section 5).
-   **No other services are needed:** no domain, public tunnel, STUN or
    TURN service.
-   **Requirements on the host PC:**
    -   Tailscale installed, signed in and connected.
    -   MagicDNS and HTTPS certificates turned on in the Tailscale
        admin console.
    -   Other VPNs must not take over Tailscale's traffic. In testing,
        Windscribe made the PC show as offline in Tailscale; it must be
        off while hosting, or configured to exclude Tailscale.

### How participants are given access

Two methods, to be confirmed during implementation (section 10):

1.  **Share the host PC only** (Tailscale "machine sharing"):
    participants can reach the host PC but not the host's other devices
    or each other. This is the preferred method.
2.  **Invite participants as users** of the host's Tailscale network:
    simpler for small groups, but the free personal plan is reported to
    allow about 6 users and is for non-commercial use, and access
    controls are then needed to limit what they can reach.

### Important technical realities

-   Media quality is limited by each participant's own connection. In
    testing, a phone with a weak mobile signal (about 0.15 Mbps upload)
    connected but had frequent freezes; this would affect any video app.
-   Tailscale's own relay servers are throttled. Calls are expected to
    work well when Tailscale finds a direct path, and may be degraded
    when it does not.
-   Video sent by the host scales with the number of participants:
    about 1.5 Mbps per receiving participant at HD quality, so about
    4.5 Mbps for a 4-person call. The host's measured upload (35 Mbps)
    is ample.
-   Free third-party service limits and terms can change and must be
    rechecked before release.

### Test results (2026-12-21 and 2026-12-22)

Tested with a dev-only test call page (`frontend/calltest/`) between the
host PC and an Android phone, through Tailscale only:

  -----------------------------------------------------------------------
  Test                       Result
  -------------------------- --------------------------------------------
  Phone on mobile data opens Works; valid HTTPS; camera allowed
  the app on the PC

  Path from mobile data      Direct (`tailscale status`), despite CGNAT

  Call on home Wi-Fi         0.06% loss, 9 ms round trip, smooth video

  Host sending 3 video       About 4 Mbps received, 0.23% loss, 20 ms
  streams (4-person load)

  Call on weak mobile signal Connected and recovered from drops, but
                             poor: many freezes, high delay
  -----------------------------------------------------------------------

Still to test: a call from mobile data with a good signal, or from
another household's network, while checking whether Tailscale reports a
direct path or a relay; and the setup for a participant with their own
Tailscale account.

## 5. Proposed technical architecture

### Application components

1.  **Windows host application**
    -   Starts/stops the local server.
    -   Provides a dashboard in the browser on the PC.
    -   Manages room configuration, file storage, quotas, backups, and
        server status.
    -   Attempts automatic server recovery after a crash.
    -   Checks that Tailscale is connected and configures
        `tailscale serve` for the app's participant port.
2.  **Web client**
    -   Responsive browser application for desktop and mobile.
    -   Handles pre-join device setup, meeting UI, chat, and file
        transfer.
    -   All backend calls go through one services layer
        (`frontend/src/services`), which already has a complete mock
        implementation.
3.  **Signaling and room coordination**
    -   Runs in the host application.
    -   Exchanges room membership and media connection information over
        a WebSocket.
    -   Uses secure, unguessable room/join tokens and optional room
        passwords.
4.  **Media server (SFU) on the host PC**
    -   Each participant sends their audio and video once to the host
        PC; the SFU forwards it to the other participants.
    -   Chosen because participants shared into the host's network can
        reach the host but not each other, so direct participant-to-
        participant (mesh) connections are not available.
    -   Should send lower-quality copies to participants with poor
        connections, and keep audio flowing when video cannot.
5.  **File service**
    -   Uploads and downloads files from the host PC.
    -   Enforces per-file, per-room, and overall storage limits.
    -   Supports ZIP downloads and dashboard-only deletion.
    -   Keeps files across application restarts.

### Two network ports

-   **Participant port:** the meeting app, API, WebSocket, files and
    media. Published to the Tailscale network with `tailscale serve`.
-   **Host port:** the dashboard and host API. Listens on the PC's
    loopback address only and is never published through
    `tailscale serve` or any tunnel.

The ports must be separate because `tailscale serve` (like most
tunnels) delivers remote requests from the loopback address. A check
such as "only allow requests from 127.0.0.1" on a shared port would
therefore let remote participants reach the dashboard.

### Stack

-   Backend: Node.js with TypeScript (agreed).
-   SFU library: to be selected (section 10).
-   API: described in `openapi.yaml` at the repository root; it must be
    updated for the SFU media connection and the two-port split.

### Scaling consideration

With an SFU, each participant uploads one stream regardless of meeting
size; the host PC's upload grows with the number of participants. The
host connection comfortably supports the initial 2--4 participants. Do
not promise unlimited scaling.

## 6. Swappable infrastructure

The connectivity provider may change later, for example to remove the
need for guests to install anything, or to a paid service. The
following boundaries keep such a change local:

-   **Reachability is outside the app.** The server only listens on
    local ports. Whatever makes it reachable --- Tailscale serve, a
    public tunnel such as Cloudflare Tunnel, or a reverse proxy on a
    cloud server --- is configuration, not code. The app learns its
    public address from settings.
-   **Media connection details come from the server.** The join response
    tells the client where the media server is and which relay servers
    (if any) to use. The client never hard-codes them, so moving the SFU
    to a cloud server or a managed service, or adding TURN, does not
    require client changes beyond a possible adapter.
-   **The media layer sits behind an interface** on both client and
    server, so the self-hosted SFU can be replaced by a managed one
    with a new adapter.
-   **The frontend's services layer** isolates every backend call, so a
    different backend can be supported by writing a new implementation
    of the same interface.
-   **Files and room data stay on the host PC** in every option; moving
    them elsewhere is out of scope and would change the core principle.
-   **Security does not rely on Tailscale.** The app enforces room
    tokens, passwords, quotas and limits itself (section 8), so it is
    already safe to expose publicly if the provider changes.

## 7. Reliability and recovery

-   Show clear connection states: connected, reconnecting, and
    disconnected.
-   Provide basic connection quality information, including a "poor
    connection" indicator on a participant's tile.
-   Where available, provide optional diagnostics such as latency,
    packet loss, and network quality.
-   When a connection is poor, prefer keeping audio over video.
-   If a participant temporarily loses internet connectivity, attempt
    reconnection quickly and allow them to rejoin. The server keeps a
    disconnected participant in the room for a 30-second grace period
    (a Wi-Fi to mobile switch or a page reload fits in it); after that
    they are removed, the others are told they left, and they rejoin.
-   If the host server crashes or becomes unavailable, participants
    should see a connection-lost state.
-   The host application should attempt to restart the server
    automatically.
-   Persistent room configurations and files must survive server
    restarts.
-   Temporary rooms should not be deleted merely because the server
    restarts; apply their normal empty-room cleanup policy after
    recovery.

## 8. Security and abuse prevention requirements

Tailscale limits who can reach the host, but the app must still protect
itself, as if it were public:

-   Use HTTPS for all browser access (provided by `tailscale serve`).
-   Use unguessable room identifiers/tokens; do not rely on easily
    guessed room names as access control.
-   Store password verifiers securely (for example, salted password
    hashes), not plaintext passwords.
-   Authorize every room action against the participant's room
    membership.
-   Validate file names and prevent path traversal.
-   Enforce upload-size and storage quotas on the server, not just in
    the browser.
-   Apply upload rate limits and sensible request limits.
-   Treat uploaded files as untrusted data; do not execute or render
    them as trusted content.
-   Protect the dashboard and file-deletion functions from remote
    access: serve them only on the loopback-only host port (section 5).
-   Share only the host PC with participants, not the whole Tailscale
    network, where the chosen sharing method allows it.
-   Consider a configurable allowed-file policy and disk-space warning
    thresholds.

## 9. Explicitly out of scope for the initial version

-   User accounts or registration in the app.
-   Joining without the Tailscale app.
-   Public internet access (Tailscale Funnel, public tunnels).
-   Waiting rooms or host approval.
-   Host-only moderation privileges.
-   Screen sharing.
-   Meeting recording.
-   Advanced chat features (editing, deletion, reactions, rich
    formatting).
-   Desktop/mobile push notifications.
-   Cloud storage or cloud backups.
-   Mandatory paid hosting or subscription.
-   Automatic Windows startup.
-   A built-in waiting queue for full rooms.

## 10. Decisions still open

Resolved on 2026-12-22: public reachability, TURN provider, media
topology, signaling deployment, and HTTPS/domain (all by the Tailscale
decision in section 4).
Resolved on 2026-12-22 in #5: storage defaults (500 MB per room and
10 GB in total, as in section 3).

1.  **Participant access method:** machine sharing or inviting users;
    confirm that a shared participant's browser resolves the host's
    `ts.net` address and accepts its certificate, and check the current
    free-plan terms.
2.  **SFU library:** choose one that runs on Windows from Node.js (for
    example mediasoup), or a standalone SFU managed by the host app.
3.  **Room password policy:** Decide whether passwords are optional per
    room and how they are shared/reset.
4.  **Chat retention:** Confirm precisely when temporary chat history is
    cleared (for example, when a room ends or when the server restarts).
5.  **Temporary-room cleanup:** Confirm whether the 10-minute empty-room
    grace period should pause during a host-server outage.
6.  **Mobile support:** Define the minimum supported browsers and
    document limitations such as background suspension, OS-dependent
    camera/speaker selection, and Tailscale using the phone's single VPN
    slot.

## 11. Suggested development stages

### Stage 1 --- Done: design and mock frontend

-   Approved visual design.
-   Full frontend running on a mock backend through a services layer,
    with tests.
-   API described in `openapi.yaml`.
-   Connectivity tested over Tailscale (section 4).

### Stage 2 --- Backend core

-   Node.js host server with the two-port split.
-   Rooms, joining, passwords, participant limits, temporary-room
    cleanup.
-   Chat and in-meeting events over the WebSocket.
-   Real implementation of the frontend services layer.
-   Windows launcher and local dashboard.

### Stage 3 --- Media

-   SFU on the host PC; audio and video for 2--4 participants.
-   Active-speaker detection, device switching, quality adaptation.
-   Test across home Wi-Fi, other networks and mobile data.

### Stage 4 --- File sharing

-   Upload/download.
-   Per-file, per-room, and overall quotas.
-   Dashboard file management and deletion.
-   Individual and ZIP downloads.
-   Optional local backups.

### Stage 5 --- Reliability and security

-   Automatic server recovery.
-   Reconnection and rejoin behavior.
-   Secure room access and password handling.
-   Upload validation, quotas, rate limits, and dashboard protection.
-   Connection status and diagnostics.

### Stage 6 --- Packaging and testing

-   Windows desktop launcher/package, including the Tailscale check
    and `tailscale serve` setup.
-   Setup guide for participants (installing Tailscale, getting
    access) and troubleshooting instructions.
-   Test persistent/temporary room lifecycle.
-   Test server restarts, host outages, and file persistence.
-   Test with the intended desktop and mobile browsers.

------------------------------------------------------------------------

## 12. Summary of agreed defaults

  -----------------------------------------------------------------------
  Area                                Agreed behavior
  ----------------------------------- -----------------------------------
  Host                                User's Windows PC

  Connectivity                        Private Tailscale network; app
                                      published with `tailscale serve`

  Guest access                        Tailscale app installed once, then
                                      a browser link with optional
                                      password; no app accounts

  Public internet access              None

  Media                               SFU on the host PC

  Initial meeting size                2--4 participants

  Participant limit                   Configurable; suggested default 4

  Full room                           Reject new participants with a
                                      clear message

  Permissions                         Equal participants; no host
                                      moderation

  Room types                          Temporary and persistent

  Persistent rooms                    Reusable and available whenever
                                      server runs

  Temporary-room cleanup              Delete after 10 minutes empty

  Pre-join                            Camera preview, device
                                      selection/test, display name

  Identity                            Browser remembers display name

  Name changes                        Allowed during meeting, no
                                      notification

  Video layout                        Responsive grid and participant
                                      focus

  Active speaker                      Automatically highlighted

  Local controls                      Mute, set volume (0--200%) or hide
                                      another participant locally

  Audio-only                          Supported

  Device switching                    Camera, mic, and speaker where
                                      browser supports it

  Chat                                Basic text, sender, timestamp,
                                      chronological; files in a chat tab

  Notifications                       In-meeting visual notices only

  Screen sharing                      No

  Recording                           No

  Files                               Uploaded to host PC; participants
                                      download

  Default file size                   50 MB, configurable

  File persistence                    Until manually deleted by user

  File deletion                       Dashboard only

  Downloads                           Individual files and ZIP

  Storage limits                      Per-room (default 500 MB) and
                                      overall (default 10 GB),
                                      configurable

  Backups                             Optional local backup

  Restart behavior                    Automatic server restart attempt

  Room/files persistence              Survive server restarts

  Dashboard                           Loopback-only port on the host PC

  External services                   Tailscale for connectivity only

  Paid infrastructure                 None required; provider swappable
                                      later (section 6)
  -----------------------------------------------------------------------

**Next recommended step:** update `openapi.yaml` for the SFU media
connection and the two-port split, then start stage 2 (backend core).
