import { describe, expect, it, vi } from 'vitest';
import { isServiceError } from '../errors';
import type { SessionEvent } from '../types';
import { TEMPORARY_ROOM_GRACE_MS, sanitizeFileName } from '../../../../backend/src/shared/rules';
import { MockBackend } from './MockBackend';
import { MB } from './seed';

const FRIDAY = 'fq8Zr2LkP0xa';
const SUNDAY = 'Hm3sV9qTt7Wd';
const QUICK = 'Qc4nB8yUe1Ko';
const GAMES = 'Bg7wX2mRp5Js';

function setup(start = Date.parse('2026-12-21T19:00:00Z')) {
  let now = start;
  const backend = new MockBackend({ now: () => now, origin: 'http://host.test' });
  return { backend, api: backend.services, advance: (ms: number) => (now += ms) };
}

async function expectCode(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(isServiceError(error), `expected ServiceError ${code}, got ${String(error)}`).toBe(true);
  expect((error as { code: string }).code).toBe(code);
}

const join = (api: MockBackend['services'], token = FRIDAY, displayName = 'Alex', password: string | undefined = 'friday') =>
  api.rooms.join(token, { displayName, password, micOn: true, camOn: true });

describe('rooms: preview and join', () => {
  it('shows a count but no names before joining', async () => {
    const { api } = setup();
    const preview = await api.rooms.getPreview(FRIDAY);
    expect(preview).toEqual({
      roomId: 'room_friday',
      name: 'Friday catch-up',
      type: 'persistent',
      participantCount: 3,
      maxParticipants: 4,
      passwordRequired: true,
    });
    expect(JSON.stringify(preview)).not.toContain('Sam');
  });

  it('rejects unknown links', async () => {
    const { api } = setup();
    await expectCode(api.rooms.getPreview('nope'), 'not_found');
    await expectCode(join(api, 'nope'), 'not_found');
  });

  it('checks the password', async () => {
    const { api } = setup();
    await expectCode(join(api, FRIDAY, 'Alex', 'wrong'), 'wrong_password');
    await expectCode(api.rooms.join(FRIDAY, { displayName: 'Alex', micOn: true, camOn: true }), 'wrong_password');
  });

  it('requires a name', async () => {
    const { api } = setup();
    await expectCode(join(api, FRIDAY, '   '), 'invalid_input');
  });

  it('rejects a full room with a clear message', async () => {
    const { api } = setup();
    const error = await api.rooms.join(QUICK, { displayName: 'Alex', micOn: true, camOn: true }).catch((e: unknown) => e);
    expect(isServiceError(error, 'room_full')).toBe(true);
    expect((error as Error).message).toContain('allows 2 people');
  });

  it('returns a snapshot with self marked and the room’s history', async () => {
    const { api } = setup();
    const session = await join(api);
    const snap = session.snapshot;
    expect(snap.participants).toHaveLength(4);
    expect(snap.participants.filter((p) => p.isSelf)).toEqual([
      { id: snap.selfId, displayName: 'Alex', micOn: true, camOn: true, isSelf: true },
    ]);
    expect(snap.messages.map((m) => m.senderName)).toEqual(['Sam Rivera', 'Maya Chen', 'Leo Novak']);
    expect(snap.files.map((f) => f.name)).toEqual(['route-map.png', 'trip-plan.pdf', 'shared-budget.xlsx']);
    expect(snap.joinUrl).toBe(`http://host.test/r/${FRIDAY}`);
    expect(snap.maxFileBytes).toBe(50 * MB);
  });

  it('fills the room: the fifth person is turned away', async () => {
    const { api } = setup();
    await join(api, FRIDAY, 'Alex');
    await expectCode(join(api, FRIDAY, 'Robin'), 'room_full');
  });

  it('refuses everything while the server is stopped', async () => {
    const { api } = setup();
    await api.host.stopServer();
    await expectCode(api.rooms.getPreview(FRIDAY), 'server_unavailable');
    await expectCode(join(api), 'server_unavailable');
  });
});

describe('session: events between participants', () => {
  it('tells others when someone joins, renames, changes media and leaves', async () => {
    const { api } = setup();
    const alex = await join(api, SUNDAY, 'Alex', 'sunday');
    const events: SessionEvent[] = [];
    alex.subscribe((e) => events.push(e));

    const robin = await join(api, SUNDAY, 'Robin', 'sunday');
    await robin.rename('Robin H');
    await robin.setMedia({ micOn: false, camOn: true });
    await robin.leave();

    expect(events.map((e) => e.type)).toEqual([
      'participant-joined',
      'participant-updated',
      'participant-updated',
      'participant-left',
    ]);
    expect(events[0]).toMatchObject({ participant: { displayName: 'Robin', isSelf: false } });
    expect(events[2]).toMatchObject({ participant: { displayName: 'Robin H', micOn: false } });
  });

  it('delivers chat to everyone, sender included, with name and time', async () => {
    const { api, backend } = setup();
    const alex = await join(api, SUNDAY, 'Alex', 'sunday');
    const robin = await join(api, SUNDAY, 'Robin', 'sunday');
    const seenByRobin: SessionEvent[] = [];
    const seenByAlex: SessionEvent[] = [];
    robin.subscribe((e) => seenByRobin.push(e));
    alex.subscribe((e) => seenByAlex.push(e));

    const sent = await alex.sendChat('  hello  ');
    expect(sent).toMatchObject({ text: 'hello', senderName: 'Alex', sentAt: '2026-12-21T19:00:00.000Z' });
    expect(seenByRobin).toEqual([{ type: 'chat-message', message: sent }]);
    expect(seenByAlex).toEqual([{ type: 'chat-message', message: sent }]);

    await expectCode(alex.sendChat('   '), 'invalid_input');

    backend.simulateChat('room_sunday', robin.snapshot.selfId, 'hi back');
    expect(seenByAlex).toHaveLength(2);
  });

  it('stops working after leaving', async () => {
    const { api } = setup();
    const session = await join(api);
    await session.leave();
    await expectCode(session.sendChat('anyone?'), 'not_in_room');
    await session.leave(); // leaving twice is harmless
  });

  it('leave after the room was deleted resolves', async () => {
    // Like DELETE /api/session, which answers 204 for any token (openapi.yaml leaveRoom).
    const { api } = setup();
    const session = await join(api);
    const events: SessionEvent[] = [];
    session.subscribe((e) => events.push(e));
    await api.host.deleteRoom('room_friday');
    events.length = 0;
    await session.leave();
    await expectCode(session.rename('Alexandra'), 'not_in_room');
    await session.leave();
    expect(events).toEqual([]);
  });

  it('leave while the server is stopped rejects, and works once it is back', async () => {
    const { api } = setup();
    const session = await join(api);
    await api.host.stopServer();
    await expectCode(session.leave(), 'server_unavailable');
    await api.host.startServer();
    await session.leave();
    expect((await api.rooms.getPreview(FRIDAY)).participantCount).toBe(3);
  });
});

describe('session: files', () => {
  const file = (name: string, bytes: number) => new File([new Uint8Array(bytes)], name);

  it('stores an upload and tells the room, with updated storage', async () => {
    const { api } = setup();
    const alex = await join(api, SUNDAY, 'Alex', 'sunday');
    const events: SessionEvent[] = [];
    alex.subscribe((e) => events.push(e));
    const progress = vi.fn();

    const stored = await alex.uploadFile(file('notes.txt', 1200), progress);

    expect(stored).toMatchObject({ name: 'notes.txt', sizeBytes: 1200, uploadedBy: 'Alex', roomId: 'room_sunday' });
    expect(progress).toHaveBeenNthCalledWith(1, 0);
    expect(progress).toHaveBeenLastCalledWith(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'file-uploaded', file: { name: 'notes.txt' } });
    const before = alex.snapshot.storage.usedBytes;
    expect(events[0].type === 'file-uploaded' && events[0].storage.usedBytes).toBe(before + 1200);

    const blob = await alex.downloadFile(stored.id);
    expect(blob.size).toBe(1200);
  });

  it('enforces the per-file limit', async () => {
    const { api } = setup();
    await api.host.updateSettings({ ...(await api.host.getSettings()), maxFileBytes: 1000 });
    const alex = await join(api, SUNDAY, 'Alex', 'sunday');
    await expectCode(alex.uploadFile(file('big.bin', 1001)), 'file_too_large');
  });

  it('enforces the per-room and total quotas', async () => {
    const { api } = setup();
    const settings = await api.host.getSettings();
    const alex = await join(api, SUNDAY, 'Alex', 'sunday'); // already holds 48.2 MB
    await api.host.updateSettings({ ...settings, roomStorageBytes: 49 * MB });
    await expectCode(alex.uploadFile(file('more.bin', MB)), 'room_storage_full');

    // Everything stored so far is about 56.9 MB.
    await api.host.updateSettings({ ...settings, roomStorageBytes: 57 * MB, totalStorageBytes: 57 * MB });
    await expectCode(alex.uploadFile(file('more.bin', MB)), 'total_storage_full');
  });

  it('strips paths and unsafe characters from file names', async () => {
    expect(sanitizeFileName('..\\..\\Windows\\evil.exe')).toBe('evil.exe');
    expect(sanitizeFileName('a/b/c:d?.txt')).toBe('c_d_.txt');
    expect(sanitizeFileName('...')).toBe('file');
    const { api } = setup();
    const alex = await join(api, SUNDAY, 'Alex', 'sunday');
    const stored = await alex.uploadFile(file('../secret.txt', 3));
    expect(stored.name).toBe('secret.txt');
  });

  it('cannot download another room’s file', async () => {
    const { api } = setup();
    const alex = await join(api, SUNDAY, 'Alex', 'sunday');
    const [fridayFile] = (await api.host.listFiles()).filter((f) => f.roomId === 'room_friday');
    await expectCode(alex.downloadFile(fridayFile.id), 'not_found');
  });

  it('zips all of the room’s files', async () => {
    const { api } = setup();
    const alex = await join(api);
    const zip = await alex.downloadAllFiles();
    expect(zip.type).toBe('application/zip');
    const bytes = new Uint8Array(await zip.arrayBuffer());
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const text = new TextDecoder().decode(bytes);
    for (const name of ['trip-plan.pdf', 'route-map.png', 'shared-budget.xlsx']) expect(text).toContain(name);
  });
});

describe('connection', () => {
  it('drops sessions when the server stops and lets them reconnect after a restart', async () => {
    const { api } = setup();
    const alex = await join(api);
    const events: SessionEvent[] = [];
    alex.subscribe((e) => events.push(e));

    await api.host.stopServer();
    expect(events.at(-1)).toMatchObject({ type: 'connection', connection: { state: 'disconnected' } });
    await expectCode(alex.reconnect(), 'server_unavailable');

    await api.host.startServer();
    expect(events.at(-1)).toMatchObject({ type: 'connection', connection: { state: 'connected' } });
  });

  it('can simulate a flaky connection and recover', async () => {
    const { api, backend } = setup();
    const alex = await join(api);
    const events: SessionEvent[] = [];
    alex.subscribe((e) => events.push(e));
    backend.simulateConnection('room_friday', { state: 'reconnecting', quality: 'poor', latencyMs: 420, packetLossPct: 9 });
    await alex.reconnect();
    expect(events.map((e) => e.type === 'connection' && e.connection.state)).toEqual(['reconnecting', 'connected']);
  });
});

describe('host', () => {
  it('lists rooms with live counts and join links', async () => {
    const { api } = setup();
    const rooms = await api.host.listRooms();
    expect(rooms.map((r) => [r.name, r.type, r.participantCount, r.maxParticipants, r.hasPassword])).toEqual([
      ['Friday catch-up', 'persistent', 3, 4, true],
      ['Family Sunday', 'persistent', 0, 6, true],
      ['Quick call', 'temporary', 2, 2, false],
      ['Board game night', 'temporary', 0, 4, false],
    ]);
    expect(rooms[0].joinUrl).toBe(`http://host.test/r/${FRIDAY}`);
    expect(rooms[3].expiresAt).toBe('2026-12-21T19:07:00.000Z');
  });

  it('creates rooms with unguessable links and validates input', async () => {
    const { api } = setup();
    const room = await api.host.createRoom({ name: ' Book club ', type: 'persistent', maxParticipants: 5, password: 'pw' });
    expect(room).toMatchObject({ name: 'Book club', maxParticipants: 5, hasPassword: true, participantCount: 0 });
    const token = room.joinUrl.split('/r/')[1];
    expect(token).toMatch(/^[A-Za-z0-9]{16}$/);
    expect((await api.rooms.getPreview(token)).name).toBe('Book club');

    await expectCode(api.host.createRoom({ name: '', type: 'persistent', maxParticipants: 4 }), 'invalid_input');
    await expectCode(api.host.createRoom({ name: 'X', type: 'persistent', maxParticipants: 1 }), 'invalid_input');
  });

  it('removes a temporary room 10 minutes after it empties, but keeps its files', async () => {
    const { api, advance } = setup();
    const robin = await api.rooms.join(GAMES, { displayName: 'Robin', micOn: true, camOn: true });
    await robin.uploadFile(new File(['x'], 'rules.txt'));
    advance(TEMPORARY_ROOM_GRACE_MS * 2);
    expect((await api.host.listRooms()).some((r) => r.name === 'Board game night')).toBe(true); // occupied

    await robin.leave();
    advance(TEMPORARY_ROOM_GRACE_MS - 1);
    expect((await api.host.listRooms()).some((r) => r.name === 'Board game night')).toBe(true);
    advance(1);
    expect((await api.host.listRooms()).some((r) => r.name === 'Board game night')).toBe(false);
    await expectCode(api.rooms.getPreview(GAMES), 'not_found');
    expect((await api.host.listFiles()).find((f) => f.name === 'rules.txt')?.roomName).toBe('Board game night');
  });

  it('never removes persistent rooms', async () => {
    const { api, advance } = setup();
    advance(TEMPORARY_ROOM_GRACE_MS * 100);
    expect((await api.host.listRooms()).map((r) => r.name)).toContain('Family Sunday');
  });

  it('deletes files and updates storage', async () => {
    const { api } = setup();
    const before = await api.host.getStorage();
    const file = (await api.host.listFiles()).find((f) => f.name === 'holiday-photos.zip')!;
    await api.host.deleteFile(file.id);
    const after = await api.host.getStorage();
    expect(after.usedBytes).toBe(before.usedBytes - file.sizeBytes);
    expect(after.rooms.map((r) => r.roomName)).not.toContain('Family Sunday');
    await expectCode(api.host.deleteFile(file.id), 'not_found');
  });

  it('validates limits', async () => {
    const { api } = setup();
    const settings = await api.host.getSettings();
    await expectCode(api.host.updateSettings({ ...settings, maxFileBytes: 0 }), 'invalid_input');
    await expectCode(api.host.updateSettings({ ...settings, roomStorageBytes: settings.totalStorageBytes + 1 }), 'invalid_input');
  });

  it('applies the openapi.yaml checks the shared rules gained in #4', async () => {
    const { api } = setup();
    const settings = await api.host.getSettings();
    await expectCode(api.host.updateSettings({ ...settings, defaultMaxParticipants: 1 }), 'invalid_input');
    await expectCode(api.host.updateSettings({ ...settings, maxFileBytes: 1.5 }), 'invalid_input');
    expect(await api.host.getSettings()).toEqual(settings); // nothing was saved

    await expectCode(api.host.createRoom({ name: 'r'.repeat(81), type: 'persistent', maxParticipants: 4 }), 'invalid_input');
    expect((await api.host.createRoom({ name: 'r'.repeat(80), type: 'persistent', maxParticipants: 4 })).name).toHaveLength(80);
  });

  it('toggles and runs backups', async () => {
    const { api, advance } = setup();
    expect((await api.host.setBackupEnabled(false)).enabled).toBe(false);
    advance(5000);
    expect((await api.host.runBackup()).lastRunAt).toBe('2026-12-21T19:00:05.000Z');
  });

  it('reports server state', async () => {
    const { api } = setup();
    expect(await api.host.getStatus()).toMatchObject({ state: 'running', autoRestart: true, publicAddress: null });
    expect((await api.host.stopServer()).state).toBe('stopped');
    expect((await api.host.restartServer()).startedAt).toBe('2026-12-21T19:00:00.000Z');
  });
});

describe('activity simulation', () => {
  it('rotates the active speaker among remote participants', async () => {
    vi.useFakeTimers();
    try {
      const backend = new MockBackend({ simulateActivity: true, origin: 'http://host.test' });
      const session = await join(backend.services);
      const speakers: Array<string | null> = [];
      session.subscribe((e) => e.type === 'active-speaker' && speakers.push(e.participantId));
      vi.advanceTimersByTime(9000);
      expect(speakers).toHaveLength(3);
      expect(speakers).not.toContain(session.snapshot.selfId);
      backend.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
