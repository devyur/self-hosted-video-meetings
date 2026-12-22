/**
 * Rooms in `meetings.db` (#5). Input is already checked by the shared rules (`checkNewRoom`);
 * the table's CHECK constraints only catch mistakes, and throw if they do.
 *
 * Passwords are hashed before they reach the table (`passwords.ts`); nothing here returns,
 * logs or stores a plain password, and no room returned carries the hash.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { NewRoom, RoomLifetime } from '../shared/rules.js';
import { hashPassword, verifyPassword } from './passwords.js';

export type RoomType = RoomLifetime['type'];

/** What `create` takes: `checkNewRoom`'s result plus the room type. `password` is `null` for none. */
export interface CreateRoomInput extends NewRoom {
  type: RoomType;
}

/** A stored room, as the endpoints of #6 and #17 need it. Times are milliseconds since the epoch. */
export interface StoredRoom {
  /** The API's `roomId`. */
  id: string;
  joinToken: string;
  name: string;
  type: RoomType;
  maxParticipants: number;
  hasPassword: boolean;
  createdAt: number;
  /** `null` while people are in the room. */
  emptySince: number | null;
}

export interface RoomStore {
  /** Stores a new, empty room (`emptySince` = `createdAt` = now). */
  create(input: CreateRoomInput): Promise<StoredRoom>;
  getById(id: string): StoredRoom | undefined;
  /** Exact and case-sensitive. */
  getByJoinToken(token: string): StoredRoom | undefined;
  /** Oldest first, ties broken by `id`. */
  list(): StoredRoom[];
  /** `true` if a room was removed. */
  delete(id: string): boolean;
  /** Updates only `emptySince`. `true` if the room exists. */
  setEmptySince(id: string, ms: number | null): boolean;
  /**
   * `true` for a room without a password, whatever is sent; for a room with one, `true` only
   * if `candidate` matches. `false` if there is no such room.
   */
  verifyRoomPassword(id: string, candidate: string | undefined): Promise<boolean>;
}

export interface RoomStoreDeps {
  now: () => number;
  newId: () => string;
  newToken: () => string;
}

/** How many more tokens `create` tries after the first one is already taken. */
export const TOKEN_RETRIES = 5;

interface RoomRow {
  id: string;
  join_token: string;
  name: string;
  type: RoomType;
  max_participants: number;
  password_hash: string | null;
  created_at: number;
  empty_since: number | null;
}

const COLUMNS = 'id, join_token, name, type, max_participants, password_hash, created_at, empty_since';

function toRoom(row: RoomRow): StoredRoom {
  return {
    id: row.id,
    joinToken: row.join_token,
    name: row.name,
    type: row.type,
    maxParticipants: row.max_participants,
    hasPassword: row.password_hash !== null,
    createdAt: row.created_at,
    emptySince: row.empty_since,
  };
}

/** SQLite's extended result code for a UNIQUE constraint. */
const SQLITE_CONSTRAINT_UNIQUE = 2067;

function isTakenToken(error: unknown): boolean {
  const { errcode, message } = error as { errcode?: number; message?: string };
  return errcode === SQLITE_CONSTRAINT_UNIQUE && String(message).includes('rooms.join_token');
}

export function createRoomStore(db: DatabaseSync, deps: RoomStoreDeps): RoomStore {
  const insert = db.prepare(
    `INSERT INTO rooms (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const byId = db.prepare(`SELECT ${COLUMNS} FROM rooms WHERE id = ?`);
  const byToken = db.prepare(`SELECT ${COLUMNS} FROM rooms WHERE join_token = ?`);
  const all = db.prepare(`SELECT ${COLUMNS} FROM rooms ORDER BY created_at, id`);
  const remove = db.prepare('DELETE FROM rooms WHERE id = ?');
  const updateEmptySince = db.prepare('UPDATE rooms SET empty_since = ? WHERE id = ?');
  const hashById = db.prepare('SELECT password_hash FROM rooms WHERE id = ?');

  const getById = (id: string) => {
    const row = byId.get(id) as RoomRow | undefined;
    return row && toRoom(row);
  };

  return {
    async create(input) {
      // Hash first (it is async); the insert below is synchronous, so nothing can come between
      // choosing a token and storing it.
      const passwordHash = input.password === null ? null : await hashPassword(input.password);
      const createdAt = deps.now();
      const id = deps.newId();
      for (let attempt = 0; ; attempt += 1) {
        const joinToken = deps.newToken();
        try {
          insert.run(id, joinToken, input.name, input.type, input.maxParticipants, passwordHash, createdAt, createdAt);
        } catch (error) {
          if (isTakenToken(error) && attempt < TOKEN_RETRIES) continue;
          if (isTakenToken(error)) {
            throw new Error(`Couldn't find an unused join token after ${TOKEN_RETRIES + 1} tries.`, { cause: error });
          }
          throw error;
        }
        return getById(id)!;
      }
    },
    getById,
    getByJoinToken(token) {
      const row = byToken.get(token) as RoomRow | undefined;
      return row && toRoom(row);
    },
    list() {
      return (all.all() as unknown as RoomRow[]).map(toRoom);
    },
    delete(id) {
      return Number(remove.run(id).changes) > 0;
    },
    setEmptySince(id, ms) {
      return Number(updateEmptySince.run(ms, id).changes) > 0;
    },
    async verifyRoomPassword(id, candidate) {
      const row = hashById.get(id) as { password_hash: string | null } | undefined;
      if (!row) return false;
      if (row.password_hash === null) return true;
      if (typeof candidate !== 'string') return false;
      return verifyPassword(candidate, row.password_hash);
    },
  };
}
