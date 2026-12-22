import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_HOST_SETTINGS, TOKEN_LENGTH, checkNewRoom } from '../shared/rules.js';
import { BUSY_TIMEOUT_MS, StoreOpenError } from './database.js';
import { DATABASE_FILE_NAME, databaseFile, openStore, type Store, type StoreOptions } from './index.js';
import { MIGRATIONS, type Migration } from './migrations.js';
import type { CreateRoomInput } from './rooms.js';

let tempRoot: string;
beforeAll(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), 'meetings-store-test-'));
});
afterAll(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

/** Every store and raw handle a test opens; closed after it, even if it fails, so Windows can delete the files. */
const opened: Array<{ close(): void }> = [];
afterEach(() => {
  for (const handle of opened.splice(0)) {
    try {
      handle.close();
    } catch {
      // already closed
    }
  }
});

let dirCount = 0;
/** A new, existing folder, with a space in its name. */
async function newDir(name = `data ${(dirCount += 1)}`): Promise<string> {
  const dir = path.join(tempRoot, `case ${(dirCount += 1)}`, name);
  await mkdir(dir, { recursive: true });
  return dir;
}

function open(options: Partial<StoreOptions> & { file: string }): Store {
  const store = openStore(options);
  opened.push(store);
  return store;
}

function raw(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  opened.push(db);
  return db;
}

function userVersion(file: string): number {
  const db = new DatabaseSync(file);
  try {
    return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  } finally {
    db.close();
  }
}

function tables(file: string): string[] {
  const db = new DatabaseSync(file);
  try {
    return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
  } finally {
    db.close();
  }
}

const room = (overrides: Partial<CreateRoomInput> = {}): CreateRoomInput => ({
  name: 'Family',
  type: 'persistent',
  maxParticipants: 4,
  password: null,
  ...overrides,
});

describe('the database file', () => {
  it('is meetings.db in the data folder', () => {
    expect(DATABASE_FILE_NAME).toBe('meetings.db');
    expect(databaseFile(path.join('C:', 'data 1'))).toBe(path.join('C:', 'data 1', 'meetings.db'));
  });

  it.each(['data 1', 'Zoë', 'Video Meetings ünïcødé 会议'])('opens in a folder named "%s"', async (name) => {
    const dir = await newDir(name);
    const file = databaseFile(dir);
    const store = open({ file });
    const created = await store.rooms.create(room());
    store.close();
    expect(await readdir(dir)).toEqual(['meetings.db']);
    expect(open({ file }).rooms.getById(created.id)).toEqual(created);
  });

  it('waits up to 5 seconds for a lock, in rollback-journal mode', async () => {
    expect(BUSY_TIMEOUT_MS).toBe(5000);
    const file = databaseFile(await newDir());
    open({ file });
    const db = raw(file);
    expect((db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('delete');
  });

  it('leaves no -wal, -shm or -journal file after close()', async () => {
    const dir = await newDir();
    const store = open({ file: databaseFile(dir) });
    await store.rooms.create(room({ password: 'pw' }));
    store.updateSettings({ ...DEFAULT_HOST_SETTINGS, defaultMaxParticipants: 6 });
    store.close();
    expect(await readdir(dir)).toEqual(['meetings.db']);
  });

  it('switches a file left in WAL mode back to the rollback journal', async () => {
    const dir = await newDir();
    const file = databaseFile(dir);
    open({ file }).close();
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL');
    db.close();
    open({ file }).close();
    expect(await readdir(dir)).toEqual(['meetings.db']);
  });

  it('close() is safe to call twice', async () => {
    const store = open({ file: databaseFile(await newDir()) });
    store.close();
    expect(() => store.close()).not.toThrow();
  });
});

describe('schema and migrations', () => {
  it('a new file ends at version 1 with the rooms and host_settings tables', async () => {
    const file = databaseFile(await newDir());
    open({ file }).close();
    expect(MIGRATIONS).toHaveLength(1);
    expect(userVersion(file)).toBe(1);
    expect(tables(file)).toEqual(['host_settings', 'rooms']);
  });

  it('opening it again runs nothing and changes nothing', async () => {
    const file = databaseFile(await newDir());
    const first = open({ file });
    const settings = first.getSettings();
    first.close();
    const before = await readFile(file);

    let ran = false;
    const watching: Migration[] = [(db) => ((ran = true), MIGRATIONS[0](db))];
    const second = open({ file, migrations: watching });
    expect(second.getSettings()).toEqual(settings);
    second.close();
    expect(ran).toBe(false);
    expect(userVersion(file)).toBe(1);
    expect((await readFile(file)).equals(before)).toBe(true);
  });

  it('runs only the migrations the file has not had, in order', async () => {
    const file = databaseFile(await newDir());
    open({ file }).close();
    const order: number[] = [];
    const later: Migration[] = [
      MIGRATIONS[0],
      (db) => (order.push(2), db.exec('CREATE TABLE extra_two (x INTEGER)')),
      (db) => (order.push(3), db.exec('CREATE TABLE extra_three (x INTEGER)')),
    ];
    open({ file, migrations: later }).close();
    expect(order).toEqual([2, 3]);
    expect(userVersion(file)).toBe(3);
    expect(tables(file)).toEqual(['extra_three', 'extra_two', 'host_settings', 'rooms']);
  });

  it('refuses a file from a newer version, naming it, and leaves it unchanged', async () => {
    const file = databaseFile(await newDir());
    open({ file }).close();
    const db = new DatabaseSync(file);
    db.exec('PRAGMA user_version = 99');
    db.close();
    const before = await readFile(file);

    expect(() => open({ file })).toThrow(StoreOpenError);
    expect(() => open({ file })).toThrow(file);
    expect(() => open({ file })).toThrow(/written by a newer version/);
    expect((await readFile(file)).equals(before)).toBe(true);
    await rm(file); // the refused open closed its handle
  });

  it('refuses a file that is not a SQLite database, naming it, and neither overwrites nor deletes it', async () => {
    const file = databaseFile(await newDir());
    await writeFile(file, 'not a database');

    expect(() => open({ file })).toThrow(StoreOpenError);
    expect(() => open({ file })).toThrow(file);
    expect(() => open({ file })).toThrow(/is not a database/);
    expect(await readFile(file, 'utf8')).toBe('not a database');
    await rm(file);
  });

  it('refuses a path it cannot open (a folder), naming it', async () => {
    const file = databaseFile(await newDir());
    await mkdir(file);
    expect(() => open({ file })).toThrow(StoreOpenError);
    expect(() => open({ file })).toThrow(file);
  });

  it('rolls back a migration that fails halfway and keeps the version', async () => {
    const file = databaseFile(await newDir());
    open({ file }).close();
    const failing: Migration[] = [
      MIGRATIONS[0],
      (db) => {
        db.exec('CREATE TABLE half_done (x INTEGER)');
        db.exec("UPDATE host_settings SET default_max_participants = 9");
        throw new Error('injected failure');
      },
    ];
    expect(() => open({ file, migrations: failing })).toThrow(/schema version 2: injected failure/);
    expect(() => open({ file, migrations: failing })).toThrow(file);
    expect(userVersion(file)).toBe(1);
    expect(tables(file)).toEqual(['host_settings', 'rooms']);
    expect(open({ file }).getSettings()).toEqual(DEFAULT_HOST_SETTINGS);
  });

  it('rolls back a failing first migration on a new file, which stays at version 0', async () => {
    const file = databaseFile(await newDir());
    const failing: Migration[] = [
      (db) => {
        MIGRATIONS[0](db);
        throw new Error('injected failure');
      },
    ];
    expect(() => open({ file, migrations: failing })).toThrow(StoreOpenError);
    expect(userVersion(file)).toBe(0);
    expect(tables(file)).toEqual([]);
  });
});

describe('rooms', () => {
  async function newStore(options: Partial<StoreOptions> = {}) {
    let clock = 1_000;
    const store = open({ file: databaseFile(await newDir()), now: () => clock, ...options });
    return { store, tick: (ms: number) => (clock += ms) };
  }

  it('create stores a room from checkNewRoom and returns it without the hash', async () => {
    const { store } = await newStore();
    const checked = checkNewRoom({ name: '  Book club  ', maxParticipants: 5, password: 'pw' });
    if (!checked.ok) throw new Error('rules refused the input');
    const created = await store.rooms.create({ ...checked.value, type: 'temporary' });

    expect(created).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
      joinToken: expect.any(String),
      name: 'Book club',
      type: 'temporary',
      maxParticipants: 5,
      hasPassword: true,
      createdAt: 1_000,
      emptySince: 1_000,
    });
    expect(created.joinToken).toHaveLength(TOKEN_LENGTH);
    expect(Object.keys(created)).not.toContain('passwordHash');
    expect(JSON.stringify(created)).not.toContain('scrypt');
    expect(store.rooms.getById(created.id)).toEqual(created);
  });

  it('a room without a password has hasPassword false and a NULL hash', async () => {
    const { store } = await newStore();
    const created = await store.rooms.create(room());
    expect(created.hasPassword).toBe(false);
    const row = raw(store.file).prepare('SELECT password_hash FROM rooms WHERE id = ?').get(created.id);
    expect(row).toEqual({ password_hash: null });
  });

  it('getById and getByJoinToken return undefined for unknown values, without errors', async () => {
    const { store } = await newStore();
    const created = await store.rooms.create(room());
    expect(store.rooms.getByJoinToken(created.joinToken)).toEqual(created);
    for (const value of ['', 'x'.repeat(1000), 'no-such-room', "' OR 1=1 --"]) {
      expect(store.rooms.getById(value)).toBeUndefined();
      expect(store.rooms.getByJoinToken(value)).toBeUndefined();
    }
  });

  it('token lookup is exact and case-sensitive', async () => {
    const { store } = await newStore({ newToken: () => 'AbcdEfghJkmnPqrs' });
    const created = await store.rooms.create(room());
    expect(store.rooms.getByJoinToken('AbcdEfghJkmnPqrs')?.id).toBe(created.id);
    expect(store.rooms.getByJoinToken('abcdefghjkmnpqrs')).toBeUndefined();
    expect(store.rooms.getByJoinToken('ABCDEFGHJKMNPQRS')).toBeUndefined();
    expect(store.rooms.getByJoinToken('AbcdEfghJkmnPqr')).toBeUndefined();
    expect(store.rooms.getByJoinToken('AbcdEfghJkmnPqrs ')).toBeUndefined();
  });

  it('list returns all rooms oldest first, ties broken by id', async () => {
    const ids = ['c', 'a', 'b', 'd'];
    const { store, tick } = await newStore({ newId: () => ids.shift()! });
    tick(10);
    await store.rooms.create(room({ name: 'C at 1010' }));
    await store.rooms.create(room({ name: 'A at 1010' }));
    tick(-5);
    await store.rooms.create(room({ name: 'B at 1005' }));
    tick(100);
    await store.rooms.create(room({ name: 'D at 1105' }));
    expect(store.rooms.list().map((r) => r.name)).toEqual(['B at 1005', 'A at 1010', 'C at 1010', 'D at 1105']);
  });

  it('delete returns true when a room was removed and false when there was none', async () => {
    const { store } = await newStore();
    const created = await store.rooms.create(room());
    expect(store.rooms.delete(created.id)).toBe(true);
    expect(store.rooms.getById(created.id)).toBeUndefined();
    expect(store.rooms.delete(created.id)).toBe(false);
    expect(store.rooms.delete('no-such-room')).toBe(false);
  });

  it('setEmptySince updates only that column', async () => {
    const { store } = await newStore();
    const created = await store.rooms.create(room({ password: 'pw' }));
    const other = await store.rooms.create(room({ name: 'Other' }));
    expect(store.rooms.setEmptySince(created.id, null)).toBe(true);
    expect(store.rooms.getById(created.id)).toEqual({ ...created, emptySince: null });
    expect(store.rooms.setEmptySince(created.id, 2 ** 41)).toBe(true);
    expect(store.rooms.getById(created.id)).toEqual({ ...created, emptySince: 2 ** 41 });
    expect(await store.rooms.verifyRoomPassword(created.id, 'pw')).toBe(true);
    expect(store.rooms.getById(other.id)).toEqual(other);
    expect(store.rooms.setEmptySince('no-such-room', 5)).toBe(false);
  });

  it('create retries with a new token when the generated one is taken', async () => {
    const tokens = ['TakenTokenAAAAAA', 'TakenTokenAAAAAA', 'TakenTokenAAAAAA', 'FreshTokenBBBBBB'];
    let calls = 0;
    const { store } = await newStore({ newToken: () => tokens[Math.min((calls += 1) - 1, tokens.length - 1)] });
    const first = await store.rooms.create(room());
    const second = await store.rooms.create(room({ name: 'Second' }));
    expect(first.joinToken).toBe('TakenTokenAAAAAA');
    expect(second.joinToken).toBe('FreshTokenBBBBBB');
    expect(calls).toBe(4);
  });

  it('create gives up after 5 retries (6 tokens tried) and stores nothing', async () => {
    let calls = 0;
    const { store } = await newStore({ newToken: () => ((calls += 1), 'SameTokenEveryTm') });
    await store.rooms.create(room());
    calls = 0;
    await expect(store.rooms.create(room({ name: 'Second' }))).rejects.toThrow(/join token/);
    expect(calls).toBe(6);
    expect(store.rooms.list()).toHaveLength(1);

    // Five repeats and then a fresh token still succeeds.
    let next = 0;
    const { store: other } = await newStore({
      newToken: () => ((next += 1) <= 6 ? 'SameTokenEveryTm' : 'DifferentTokenXY'),
    });
    await other.rooms.create(room());
    expect((await other.rooms.create(room({ name: 'Second' }))).joinToken).toBe('DifferentTokenXY');
  });

  it.each([
    ['maxParticipants 1', { maxParticipants: 1 }],
    ['maxParticipants 17', { maxParticipants: 17 }],
    ['maxParticipants 2.5', { maxParticipants: 2.5 }],
    ["type 'other'", { type: 'other' as CreateRoomInput['type'] }],
  ])('a row the constraints refuse (%s) throws and stores nothing', async (_label, overrides) => {
    const { store } = await newStore();
    await expect(store.rooms.create(room(overrides))).rejects.toThrow();
    expect(store.rooms.list()).toEqual([]);
  });

  it('two rooms never share an id or a token', async () => {
    const { store } = await newStore();
    const rooms = await Promise.all(Array.from({ length: 20 }, (_, i) => store.rooms.create(room({ name: `R${i}` }))));
    expect(new Set(rooms.map((r) => r.id)).size).toBe(20);
    expect(new Set(rooms.map((r) => r.joinToken)).size).toBe(20);
  });
});

describe('room passwords', () => {
  it('verifyRoomPassword: any candidate for a room without a password, only the right one otherwise', async () => {
    const store = open({ file: databaseFile(await newDir()) });
    const open_ = await store.rooms.create(room());
    const locked = await store.rooms.create(room({ name: 'Locked', password: 'caf\u00e9 pw' }));

    for (const candidate of [undefined, '', 'anything']) {
      expect(await store.rooms.verifyRoomPassword(open_.id, candidate)).toBe(true);
    }
    expect(await store.rooms.verifyRoomPassword(locked.id, 'caf\u00e9 pw')).toBe(true);
    expect(await store.rooms.verifyRoomPassword(locked.id, 'cafe\u0301 pw')).toBe(true);
    for (const candidate of [undefined, '', 'wrong', ' caf\u00e9 pw', 'CAF\u00c9 PW']) {
      expect(await store.rooms.verifyRoomPassword(locked.id, candidate)).toBe(false);
    }
    expect(await store.rooms.verifyRoomPassword('no-such-room', undefined)).toBe(false);
  });

  it('stores only a scrypt hash: the plain password is nowhere in the table or the file', async () => {
    const password = 'Plain-Text-Password-42';
    const dir = await newDir();
    const file = databaseFile(dir);
    const store = open({ file });
    const created = await store.rooms.create(room({ password }));

    const rows = raw(file).prepare('SELECT * FROM rooms').all();
    expect(JSON.stringify(rows)).not.toContain(password);
    expect((rows[0] as { password_hash: string }).password_hash).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(JSON.stringify(created)).not.toContain(password);
    store.close();
    for (const handle of opened.splice(0)) handle.close();

    const bytes = await readFile(file);
    for (const encoding of ['utf8', 'utf16le', 'latin1'] as const) {
      expect(bytes.includes(Buffer.from(password, encoding)), encoding).toBe(false);
    }
    expect(await readdir(dir)).toEqual(['meetings.db']);
  });
});

describe('host settings', () => {
  it('a new database has the mock defaults', async () => {
    const store = open({ file: databaseFile(await newDir()) });
    expect(store.getSettings()).toEqual({
      maxFileBytes: 52_428_800,
      roomStorageBytes: 524_288_000,
      totalStorageBytes: 10_737_418_240,
      defaultMaxParticipants: 4,
    });
    expect(store.getSettings()).toEqual(DEFAULT_HOST_SETTINGS);
  });

  it('updateSettings replaces all four values, and values above 2^31 come back as plain numbers', async () => {
    const store = open({ file: databaseFile(await newDir()) });
    const settings = {
      maxFileBytes: 10 * 1024 ** 3,
      roomStorageBytes: 2 ** 40,
      totalStorageBytes: 2 ** 40,
      defaultMaxParticipants: 16,
    };
    store.updateSettings(settings);
    const read = store.getSettings();
    expect(read).toEqual(settings);
    for (const value of Object.values(read)) expect(typeof value).toBe('number');
  });

  it('refuses values the constraints forbid and keeps the old ones', async () => {
    const store = open({ file: databaseFile(await newDir()) });
    expect(() => store.updateSettings({ ...DEFAULT_HOST_SETTINGS, maxFileBytes: 0 })).toThrow();
    expect(() => store.updateSettings({ ...DEFAULT_HOST_SETTINGS, defaultMaxParticipants: 1 })).toThrow();
    expect(store.getSettings()).toEqual(DEFAULT_HOST_SETTINGS);
  });

  it('the table holds a single row', async () => {
    const store = open({ file: databaseFile(await newDir()) });
    const db = raw(store.file);
    expect(() => db.prepare('INSERT INTO host_settings VALUES (2, 1, 1, 1, 4)').run()).toThrow();
    expect(db.prepare('SELECT COUNT(*) AS n FROM host_settings').get()).toEqual({ n: 1 });
  });
});

describe('restart persistence', () => {
  it('rooms, passwords and settings come back after close() and open()', async () => {
    const dir = await newDir();
    const file = databaseFile(dir);
    let clock = 1_700_000_000_000;
    const first = open({ file, now: () => clock });

    const persistent = await first.rooms.create(room({ name: 'Family', password: 'family pw', maxParticipants: 6 }));
    clock += 1_000;
    const temporary = await first.rooms.create(room({ name: 'Quick chat', type: 'temporary', maxParticipants: 2 }));
    first.rooms.setEmptySince(temporary.id, clock + 5_000);
    clock += 1_000;
    const plain = await first.rooms.create(room({ name: 'Open room', maxParticipants: 16 }));
    first.rooms.setEmptySince(plain.id, null);
    const deleted = await first.rooms.create(room({ name: 'Gone' }));
    expect(first.rooms.delete(deleted.id)).toBe(true);
    const settings = { maxFileBytes: 100, roomStorageBytes: 2 ** 33, totalStorageBytes: 2 ** 40, defaultMaxParticipants: 8 };
    first.updateSettings(settings);
    const before = first.rooms.list();
    first.close();

    const second = open({ file, now: () => 0 });
    expect(second.rooms.list()).toEqual(before);
    expect(second.rooms.getById(persistent.id)).toEqual(persistent);
    expect(second.rooms.getById(temporary.id)).toEqual({ ...temporary, emptySince: 1_700_000_006_000 });
    expect(second.rooms.getById(plain.id)).toEqual({ ...plain, emptySince: null });
    expect(second.rooms.getByJoinToken(persistent.joinToken)?.id).toBe(persistent.id);
    expect(second.rooms.getById(deleted.id)).toBeUndefined();
    expect(second.rooms.getByJoinToken(deleted.joinToken)).toBeUndefined();
    expect(await second.rooms.verifyRoomPassword(persistent.id, 'family pw')).toBe(true);
    expect(await second.rooms.verifyRoomPassword(persistent.id, 'wrong')).toBe(false);
    expect(await second.rooms.verifyRoomPassword(plain.id, undefined)).toBe(true);
    expect(second.getSettings()).toEqual(settings);
    second.close();
    expect(await readdir(dir)).toEqual(['meetings.db']);
  });
});
