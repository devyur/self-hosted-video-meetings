# End-to-end test scenario

A check a person runs on real devices to confirm the app works as a whole. Run it after any
release-worthy change, and as the "human check" for issues that need one. Parts that can't
work yet (because their issue isn't done) are skipped and noted.

## You need

- The host PC with the app and Tailscale running, and no other VPN in the way (for example
  Windscribe disconnected).
- A second device, ideally a phone, with Tailscale connected.
- For the full check: a third device or person on a different network (mobile data or
  another household).

## Steps

### 1. Host

1. Start the app with the launcher. The dashboard opens without asking for a password.
2. The dashboard shows the server running and Tailscale connected, with the participant
   address.
3. Create a persistent room "Test room" with password `test1234` and a limit of 3 people.
4. Copy its join link.

### 2. Joining

5. On the host PC, open the link, enter the password, choose a name, and join. Camera and
   microphone work in the preview and in the meeting.
6. On the phone, open the link. The pre-join page shows "1 person in the call" but not who.
7. Enter a wrong password: a clear "wrong password" message, no entry.
8. Enter the right password and join. Both devices see and hear each other. The active
   speaker is highlighted when talking.

### 3. In the meeting

9. Send a chat message from each device. Both appear on both, in order, with name and time.
10. Upload a small file from the phone. The PC gets a notice and can download it.
11. Download all files as a ZIP on the PC. It opens and contains the file.
12. Turn the phone's camera off and on, and mute and unmute. The PC shows each change.
13. On the PC, set the phone's volume to 50% and hide its video. The phone's own view
    doesn't change.
14. Rename yourself on the phone. The PC shows the new name.

### 4. Limits and recovery

15. With 3 people in the room, a fourth join attempt shows "room full".
16. Switch the phone between Wi-Fi and mobile data. The call shows "reconnecting" and
    recovers by itself.
17. Restart the server from the dashboard. Both devices show the connection was lost, then
    recover. The room and its files are still there; chat follows the retention rule in
    the spec.
18. Leave on the phone, then rejoin with the same link. The seat was freed.

### 5. Host only

19. On the phone, try the dashboard path on the participant address. It isn't available.
20. On the PC, delete the uploaded file from the dashboard. It disappears from the room.
21. Create a temporary room, join and leave it. Ten minutes later it is gone from the list.

## Recording results

Write the date, devices and networks used, and PASS or FAIL per step, in the issue being
checked (or a new issue for each failure).
