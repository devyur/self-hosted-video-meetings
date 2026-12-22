/**
 * Dev-only test call between two devices, to check video over Tailscale before the real
 * media layer exists. Signaling goes through the dev server (dev/callTestSignaling.ts).
 * Not part of the app and not in production builds.
 */

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const me = Math.random().toString(36).slice(2, 8);
const device = /Android|iPhone|iPad/i.test(navigator.userAgent) ? 'phone' : 'PC';

let peerId: string | null = null;
let pc: RTCPeerConnection | null = null;
let local: MediaStream | null = null;
let since = -1;
let polling = false;
let statsTimer: ReturnType<typeof setInterval> | undefined;
let pendingCandidates: RTCIceCandidateInit[] = [];
let settings = { height: 720, bitrateKbps: 1500, copies: 1, tailscaleOnly: true };
let localTailscaleCandidates = 0;

/* ---------- signaling ---------- */

async function send(type: string, data?: unknown, to?: string) {
  await fetch('/__calltest/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: me, to, type, data }),
  });
}

async function pollLoop() {
  polling = true;
  while (polling) {
    try {
      const res = await fetch(`/__calltest/poll?me=${me}&since=${since}`, { cache: 'no-store' });
      const body = (await res.json()) as { seq: number; messages: Array<{ seq: number; from: string; type: string; data?: unknown }> };
      for (const m of body.messages) {
        since = Math.max(since, m.seq);
        await onMessage(m.from, m.type, m.data);
      }
      if (body.messages.length === 0) since = Math.max(since, body.seq);
    } catch {
      setStatus('Lost contact with the PC’s dev server, retrying…', 'warn');
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function onMessage(from: string, type: string, data: unknown) {
  if (type === 'hello') {
    if (peerId === from) return;
    peerId = from;
    resetPeer();
    await send('hello', undefined, from); // let them know about us too
    if (me < from) await makeOffer(); // exactly one side starts
    setStatus('Found the other device, connecting…', 'warn');
  } else if (from !== peerId) {
    return; // a third tab or a stale message
  } else if (type === 'offer') {
    const conn = ensurePeer();
    await conn.setRemoteDescription(data as RTCSessionDescriptionInit);
    await flushCandidates();
    const answer = await conn.createAnswer();
    await conn.setLocalDescription(answer);
    await send('answer', conn.localDescription, from);
    // An answer can only accept what the offer proposed. If this side has extra video
    // copies the other side didn't offer for, propose them now in a follow-up offer.
    if (conn.getTransceivers().some((t) => t.mid === null)) await makeOffer();
  } else if (type === 'answer') {
    await pc?.setRemoteDescription(data as RTCSessionDescriptionInit);
    await flushCandidates();
  } else if (type === 'candidate') {
    const c = data as RTCIceCandidateInit;
    if (settings.tailscaleOnly && !isTailscaleCandidate(c.candidate ?? '')) return;
    if (pc?.remoteDescription) await pc.addIceCandidate(c).catch(() => {});
    else pendingCandidates.push(c);
  } else if (type === 'bye') {
    peerId = null;
    resetPeer();
    setStatus('The other device hung up. Waiting for it to start again…', 'warn');
  }
}

async function flushCandidates() {
  const list = pendingCandidates;
  pendingCandidates = [];
  for (const c of list) await pc?.addIceCandidate(c).catch(() => {});
}

/* ---------- Tailscale-only filter ---------- */

/** Tailscale uses 100.64.0.0/10 for IPv4 and fd7a:115c:a1e0::/48 for IPv6. */
function isTailscaleAddress(address: string) {
  const v4 = address.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (v4) return Number(v4[1]) === 100 && Number(v4[2]) >= 64 && Number(v4[2]) <= 127;
  return address.toLowerCase().startsWith('fd7a:115c:a1e0:');
}

function isTailscaleCandidate(candidate: string) {
  const address = candidate.split(' ')[4] ?? '';
  return isTailscaleAddress(address);
}

/* ---------- WebRTC ---------- */

function ensurePeer(): RTCPeerConnection {
  if (pc) return pc;
  const conn = new RTCPeerConnection({
    iceServers: settings.tailscaleOnly ? [] : [{ urls: 'stun:stun.l.google.com:19302' }],
  });
  pc = conn;
  localTailscaleCandidates = 0;

  for (const track of local?.getAudioTracks() ?? []) conn.addTrack(track, local!);
  const video = local?.getVideoTracks()[0];
  for (let i = 0; video && i < settings.copies; i++) {
    const copy = i === 0 ? video : video.clone();
    const sender = conn.addTrack(copy, new MediaStream([copy]));
    const params = sender.getParameters();
    params.encodings = params.encodings?.length ? params.encodings : [{}];
    params.encodings[0].maxBitrate = settings.bitrateKbps * 1000;
    sender.setParameters(params).catch(() => {});
  }

  conn.onicecandidate = (e) => {
    if (!e.candidate) {
      if (settings.tailscaleOnly && localTailscaleCandidates === 0) {
        setStatus('This device offered no Tailscale address. Is the Tailscale app connected?', 'bad');
      }
      return;
    }
    if (settings.tailscaleOnly) {
      if (!isTailscaleCandidate(e.candidate.candidate)) return;
      localTailscaleCandidates += 1;
    }
    void send('candidate', e.candidate.toJSON(), peerId ?? undefined);
  };

  conn.ontrack = (e) => {
    const stream = e.streams[0] ?? new MediaStream([e.track]);
    if (e.track.kind === 'audio') {
      const audio = $<HTMLAudioElement>('remoteAudio');
      audio.srcObject = stream;
      audio.muted = !$<HTMLInputElement>('sound').checked;
      return;
    }
    if (document.getElementById(`remote-${stream.id}`)) return;
    const count = document.querySelectorAll('[data-remote]').length + 1;
    addTile(`remote-${stream.id}`, stream, `From the other device · copy ${count}`, true);
  };

  conn.onconnectionstatechange = () => {
    const state = conn.connectionState;
    if (state === 'connected') setStatus('Connected', 'ok');
    else if (state === 'disconnected') setStatus('Connection interrupted, trying to recover…', 'warn');
    else if (state === 'failed') setStatus('Connection failed. Both devices on Tailscale? Try again, or untick “Tailscale addresses only” to compare.', 'bad');
    else if (state === 'connecting') setStatus('Connecting…', 'warn');
  };

  startStats(conn);
  return conn;
}

async function makeOffer() {
  const conn = ensurePeer();
  const offer = await conn.createOffer();
  await conn.setLocalDescription(offer);
  await send('offer', conn.localDescription, peerId ?? undefined);
}

function resetPeer() {
  clearInterval(statsTimer);
  pc?.close();
  pc = null;
  pendingCandidates = [];
  document.querySelectorAll('[data-remote]').forEach((el) => el.remove());
}

/* ---------- UI ---------- */

function setStatus(text: string, tone: 'ok' | 'warn' | 'bad') {
  const el = $('status');
  el.textContent = text;
  el.className = tone;
}

function addTile(id: string, stream: MediaStream, label: string, remote: boolean) {
  const tile = document.createElement('div');
  tile.className = 'tile';
  tile.id = id;
  if (remote) tile.dataset.remote = 'true';
  const video = document.createElement('video');
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true; // sound plays through the separate audio element
  video.srcObject = stream;
  const tag = document.createElement('span');
  tag.textContent = label;
  tile.append(video, tag);
  $('videos').append(tile);
}

async function start() {
  settings = {
    height: Number($<HTMLSelectElement>('quality').value),
    bitrateKbps: Number($<HTMLSelectElement>('bitrate').value),
    copies: Number($<HTMLSelectElement>('copies').value),
    tailscaleOnly: $<HTMLInputElement>('tailscaleOnly').checked,
  };
  $<HTMLButtonElement>('start').disabled = true;
  try {
    // Camera permission also lets the browser reveal real network addresses, which the
    // Tailscale-only filter needs.
    local = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: { facingMode: 'user', height: { ideal: settings.height }, frameRate: { ideal: 30 } },
    });
  } catch (err) {
    $<HTMLButtonElement>('start').disabled = false;
    alert(`Camera or microphone blocked: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  $('setup').hidden = true;
  $('live').hidden = false;
  addTile('local', local, `This ${device} (you)`, false);
  const audio = document.createElement('audio');
  audio.id = 'remoteAudio';
  audio.autoplay = true;
  document.body.append(audio);

  setStatus('Waiting for the other device to press Start…', 'warn');
  await fetch(`/__calltest/poll?me=${me}&since=-1`)
    .then((r) => r.json())
    .then((b: { seq: number }) => (since = b.seq));
  void pollLoop();
  await send('hello');
}

function hangUp() {
  polling = false;
  if (peerId) void send('bye', undefined, peerId);
  resetPeer();
  local?.getTracks().forEach((t) => t.stop());
  location.reload();
}

$('start').addEventListener('click', () => void start());
$('hangup').addEventListener('click', hangUp);
$('sound').addEventListener('change', (e) => {
  const audio = document.getElementById('remoteAudio') as HTMLAudioElement | null;
  if (audio) audio.muted = !(e.target as HTMLInputElement).checked;
});
$('copy').addEventListener('click', () => {
  const text = $<HTMLTextAreaElement>('summary').value;
  navigator.clipboard.writeText(text).then(
    () => ($('copy').textContent = 'Copied'),
    () => $<HTMLTextAreaElement>('summary').select(),
  );
});
window.addEventListener('pagehide', () => {
  if (peerId) navigator.sendBeacon('/__calltest/send', JSON.stringify({ from: me, to: peerId, type: 'bye' }));
});

/* ---------- statistics ---------- */

interface Totals {
  seconds: number;
  inBytes: number;
  outBytes: number;
  lost: number;
  received: number;
  worstLossPct: number;
  lowestInKbps: number;
  maxRttMs: number;
  rttSum: number;
  rttCount: number;
  freezes: number;
  freezeSeconds: number;
  disconnects: number;
  path: string;
  outLimitedBy: Set<string>;
  inResolution: string;
}

function startStats(conn: RTCPeerConnection) {
  clearInterval(statsTimer);
  const totals: Totals = {
    seconds: 0, inBytes: 0, outBytes: 0, lost: 0, received: 0, worstLossPct: 0, lowestInKbps: Infinity,
    maxRttMs: 0, rttSum: 0, rttCount: 0, freezes: 0, freezeSeconds: 0, disconnects: 0, path: '', outLimitedBy: new Set(), inResolution: '',
  };
  let prev = { inBytes: 0, outBytes: 0, lost: 0, received: 0 };
  let wasConnected = true;

  statsTimer = setInterval(async () => {
    if (conn.connectionState !== 'connected') {
      if (wasConnected && totals.seconds > 0) totals.disconnects += 1;
      wasConnected = false;
      return;
    }
    wasConnected = true;
    const report = await conn.getStats();
    let inBytes = 0, outBytes = 0, lost = 0, received = 0, freezes = 0, freezeSeconds = 0;
    let fps = 0, width = 0, height = 0, jitterMs = 0, rttMs: number | null = null, available: number | null = null;
    const limitedBy = new Set<string>();
    let pairId = '';
    const byId = new Map<string, Record<string, unknown>>();

    report.forEach((s: Record<string, unknown>) => {
      byId.set(s.id as string, s);
      if (s.type === 'inbound-rtp') {
        inBytes += (s.bytesReceived as number) ?? 0;
        lost += Math.max(0, (s.packetsLost as number) ?? 0);
        received += (s.packetsReceived as number) ?? 0;
        if (s.kind === 'video') {
          freezes += (s.freezeCount as number) ?? 0;
          freezeSeconds += (s.totalFreezesDuration as number) ?? 0;
          fps = Math.max(fps, (s.framesPerSecond as number) ?? 0);
          width = Math.max(width, (s.frameWidth as number) ?? 0);
          height = Math.max(height, (s.frameHeight as number) ?? 0);
          jitterMs = Math.max(jitterMs, ((s.jitter as number) ?? 0) * 1000);
        }
      } else if (s.type === 'outbound-rtp') {
        outBytes += (s.bytesSent as number) ?? 0;
        const reason = s.qualityLimitationReason as string | undefined;
        if (s.kind === 'video' && reason && reason !== 'none') limitedBy.add(reason);
      } else if (s.type === 'transport' && s.selectedCandidatePairId) {
        pairId = s.selectedCandidatePairId as string;
      }
    });
    report.forEach((s: Record<string, unknown>) => {
      if (!pairId && s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pairId = s.id as string;
    });
    const pair = byId.get(pairId);
    if (pair) {
      if (typeof pair.currentRoundTripTime === 'number') rttMs = Math.round(pair.currentRoundTripTime * 1000);
      if (typeof pair.availableOutgoingBitrate === 'number') available = Math.round(pair.availableOutgoingBitrate / 1000);
      const l = byId.get(pair.localCandidateId as string);
      const r = byId.get(pair.remoteCandidateId as string);
      const addr = (c?: Record<string, unknown>) => `${(c?.address ?? c?.ip ?? '?') as string} (${(c?.candidateType ?? '?') as string}, ${(c?.protocol ?? '?') as string})`;
      totals.path = `${addr(l)} → ${addr(r)}`;
      const viaTailscale = isTailscaleAddress(String(l?.address ?? l?.ip ?? '')) && isTailscaleAddress(String(r?.address ?? r?.ip ?? ''));
      $('path').textContent = `· path: ${totals.path}${viaTailscale ? ' · via Tailscale' : ''}`;
    }

    const inKbps = ((inBytes - prev.inBytes) * 8) / 1000;
    const outKbps = ((outBytes - prev.outBytes) * 8) / 1000;
    const dLost = lost - prev.lost;
    const dRecv = received - prev.received;
    const lossPct = dLost + dRecv > 0 ? (dLost / (dLost + dRecv)) * 100 : 0;
    prev = { inBytes, outBytes, lost, received };

    if (totals.seconds > 0) {
      totals.worstLossPct = Math.max(totals.worstLossPct, lossPct);
      totals.lowestInKbps = Math.min(totals.lowestInKbps, inKbps);
    }
    totals.seconds += 1;
    totals.inBytes = inBytes;
    totals.outBytes = outBytes;
    totals.lost = lost;
    totals.received = received;
    totals.freezes = freezes;
    totals.freezeSeconds = freezeSeconds;
    if (rttMs !== null) {
      totals.maxRttMs = Math.max(totals.maxRttMs, rttMs);
      totals.rttSum += rttMs;
      totals.rttCount += 1;
    }
    limitedBy.forEach((r) => totals.outLimitedBy.add(r));
    if (width) totals.inResolution = `${width}×${height}`;

    renderLive({ inKbps, outKbps, lossPct, fps, width, height, rttMs, jitterMs, freezes, available, limitedBy });
    renderSummary(totals);
  }, 1000);
}

function grade(value: number, good: number, fair: number, higherIsBetter = true) {
  if (higherIsBetter) return value >= good ? 'good' : value >= fair ? 'fair' : 'poor';
  return value <= good ? 'good' : value <= fair ? 'fair' : 'poor';
}

function renderLive(v: {
  inKbps: number; outKbps: number; lossPct: number; fps: number; width: number; height: number;
  rttMs: number | null; jitterMs: number; freezes: number; available: number | null; limitedBy: Set<string>;
}) {
  const items: Array<[string, string, string]> = [
    ['Receiving', `${(v.inKbps / 1000).toFixed(2)} Mbps`, grade(v.inKbps, 800, 300)],
    ['Sending', `${(v.outKbps / 1000).toFixed(2)} Mbps`, v.limitedBy.has('bandwidth') ? 'fair' : 'good'],
    ['Incoming video', v.width ? `${v.width}×${v.height} · ${Math.round(v.fps)} fps` : '—', grade(v.fps, 24, 12)],
    ['Data lost', `${v.lossPct.toFixed(1)} %`, grade(v.lossPct, 1, 5, false)],
    ['Round trip', v.rttMs === null ? '—' : `${v.rttMs} ms`, v.rttMs === null ? 'fair' : grade(v.rttMs, 150, 400, false)],
    ['Jitter', `${Math.round(v.jitterMs)} ms`, grade(v.jitterMs, 30, 80, false)],
    ['Freezes so far', String(v.freezes), grade(v.freezes, 0, 3, false)],
    ['Room to send', v.available === null ? '—' : `${(v.available / 1000).toFixed(1)} Mbps`, v.available === null ? 'fair' : grade(v.available, 2000, 800)],
  ];
  $('stats').innerHTML = '';
  for (const [name, value, tone] of items) {
    const div = document.createElement('div');
    div.className = `stat ${tone}`;
    div.textContent = name;
    const b = document.createElement('b');
    b.textContent = value;
    div.append(b);
    $('stats').append(div);
  }
  $('statsCard').hidden = false;
}

function renderSummary(t: Totals) {
  const avgIn = t.seconds ? ((t.inBytes * 8) / 1000 / t.seconds / 1000).toFixed(2) : '0';
  const avgOut = t.seconds ? ((t.outBytes * 8) / 1000 / t.seconds / 1000).toFixed(2) : '0';
  const loss = t.lost + t.received > 0 ? ((t.lost / (t.lost + t.received)) * 100).toFixed(2) : '0';
  const lines = [
    `Test call results (${device}, measured on this device)`,
    `Settings: ${settings.height}p, max ${settings.bitrateKbps / 1000} Mbps per copy, sending ${settings.copies} cop${settings.copies === 1 ? 'y' : 'ies'}, Tailscale only: ${settings.tailscaleOnly ? 'yes' : 'no'}`,
    `Connected for: ${t.seconds} s, interruptions: ${t.disconnects}`,
    `Path: ${t.path || 'unknown'}`,
    `Average receiving: ${avgIn} Mbps (lowest second: ${Number.isFinite(t.lowestInKbps) ? (t.lowestInKbps / 1000).toFixed(2) : '—'} Mbps)`,
    `Average sending: ${avgOut} Mbps${t.outLimitedBy.size ? ` (quality lowered because of: ${[...t.outLimitedBy].join(', ')})` : ''}`,
    `Video copies received: ${document.querySelectorAll('[data-remote]').length}`,
    `Incoming video size: ${t.inResolution || '—'}`,
    `Data lost: ${loss} % overall, worst second ${t.worstLossPct.toFixed(1)} %`,
    `Round trip: average ${t.rttCount ? Math.round(t.rttSum / t.rttCount) : '—'} ms, worst ${t.maxRttMs || '—'} ms`,
    `Video freezes: ${t.freezes} (${t.freezeSeconds.toFixed(1)} s frozen in total)`,
  ];
  $<HTMLTextAreaElement>('summary').value = lines.join('\n');
  $('summaryCard').hidden = false;
}
