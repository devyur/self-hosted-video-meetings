// @vitest-environment node
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startSeededServer, type SeededServer } from '../../../e2e/seededServer';
import { isServiceError, type ServiceError } from '../errors';
import type { MeetingSession } from '../MeetingServices';
import type { SessionEvent } from '../types';
import { HttpRoomsService } from './HttpRoomsService';

// The HTTP services against the real server: the backend's seeded dev server
// (`npm run dev:seeded`) as a child process on free ports, with its own temp data folder.
// The services fetch it directly through a test-only base URL; the app uses relative paths.

let server: SeededServer;
let rooms: HttpRoomsService;
const sessions: MeetingSession[] = [];

beforeAll(async () => {
  server = await startSeededServer();
  rooms = new HttpRoomsService({ baseUrl: server.info.participantUrl });
}, 90_000);

afterAll(async () => {
  // Also runs when a test failed; the data folder is deleted after the database is closed.
  await Promise.allSettled(sessions.map((s) => s.leave()));
  await server?.stop();
  if (server) expect(existsSync(server.info.dataDir)).toBe(false);
}, 30_000);

async function join(key: 'password' | 'open' | 'small', displayName: string, password?: string) {
  const room = server.room(key);
  const session = await rooms.join(room.token, { displayName, password: password ?? room.password ?? undefined, micOn: true, camOn: true });
  sessions.push(session);
  return session;
}

async function errorOf(promise: Promise<unknown>): Promise<ServiceError> {
  const error = await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e,
  );
  expect(isServiceError(error), `expected a ServiceError, got ${String(error)}`).toBe(true);
  return error as ServiceError;
}

describe('HTTP services against the real server', () => {
  it('shows a room preview', async () => {
    const room = server.room('password');
    expect(await rooms.getPreview(room.token)).toEqual({
      roomId: expect.any(String),
      name: room.name,
      type: 'persistent',
      participantCount: 0,
      maxParticipants: 4,
      passwordRequired: true,
    });
  });

  it('joins, renames, sets media and leaves', async () => {
    const room = server.room('password');
    const alex = await join('password', 'Alex');
    expect(alex.snapshot.roomName).toBe(room.name);
    expect(alex.snapshot.participants).toEqual([
      { id: alex.snapshot.selfId, displayName: 'Alex', micOn: true, camOn: true, isSelf: true },
    ]);

    const robin = await join('password', 'Robin');
    expect(robin.snapshot.participants.filter((p) => p.isSelf).map((p) => p.id)).toEqual([robin.snapshot.selfId]);
    expect(robin.snapshot.participants).toHaveLength(2);
    expect((await rooms.getPreview(room.token)).participantCount).toBe(2);

    const events: SessionEvent[] = [];
    alex.subscribe((e) => events.push(e));
    await alex.rename('Alexandra');
    await alex.setMedia({ micOn: false, camOn: true });
    expect(events).toEqual([
      { type: 'participant-updated', participant: { id: alex.snapshot.selfId, displayName: 'Alexandra', micOn: true, camOn: true, isSelf: true } },
      { type: 'participant-updated', participant: { id: alex.snapshot.selfId, displayName: 'Alexandra', micOn: false, camOn: true, isSelf: true } },
    ]);
    // The other session is still valid on the server.
    await expect(robin.reconnect()).resolves.toBeUndefined();

    await alex.leave();
    expect((await rooms.getPreview(room.token)).participantCount).toBe(1);
    await alex.leave(); // leaving twice is harmless

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect((await errorOf(alex.rename('Again'))).code).toBe('not_in_room');
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    await robin.leave();
    expect((await rooms.getPreview(room.token)).participantCount).toBe(0);
  });

  it('refuses a wrong password', async () => {
    const error = await errorOf(rooms.join(server.room('password').token, { displayName: 'Alex', password: 'nope', micOn: true, camOn: true }));
    expect(error.code).toBe('wrong_password');
  });

  it('refuses an invalid name with the server message', async () => {
    const error = await errorOf(rooms.join(server.room('open').token, { displayName: '   ', micOn: true, camOn: true }));
    expect(error.code).toBe('invalid_input');
    expect(error.message).not.toBe('');
  });

  it('refuses a third person in the 2-person room', async () => {
    await join('small', 'One');
    await join('small', 'Two');
    expect((await errorOf(join('small', 'Three'))).code).toBe('room_full');
  });

  it('refuses an unknown token', async () => {
    for (const token of ['nope', 'a/b', 'x?y=1', 'a#b']) {
      expect((await errorOf(rooms.getPreview(token))).code).toBe('not_found');
      expect((await errorOf(rooms.join(token, { displayName: 'Alex', micOn: true, camOn: true }))).code).toBe('not_found');
    }
  });

  it('reports server_unavailable once the server has stopped', async () => {
    await Promise.allSettled(sessions.map((s) => s.leave()));
    await server.stop();
    expect(existsSync(server.info.dataDir)).toBe(false);
    expect((await errorOf(rooms.getPreview(server.room('open').token))).code).toBe('server_unavailable');
  });
});
