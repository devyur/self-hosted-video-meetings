/**
 * The server's storage (#5): rooms and host settings in one SQLite file, `meetings.db` in the
 * data folder. Only this folder talks to the database; endpoints get a `Store` from
 * `RunningServer.store` (#6, #17, #18).
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { randomToken } from '../shared/rules.js';
import { openDatabase } from './database.js';
import type { Migration } from './migrations.js';
import { createRoomStore, type RoomStore } from './rooms.js';
import { createSettingsStore, type HostSettings } from './settings.js';

export { StoreOpenError, BUSY_TIMEOUT_MS } from './database.js';
export { hashPassword, verifyPassword } from './passwords.js';
export type { CreateRoomInput, RoomStore, RoomType, StoredRoom } from './rooms.js';
export type { HostSettings } from './settings.js';

/** The database file's name inside the data folder. */
export const DATABASE_FILE_NAME = 'meetings.db';

export function databaseFile(dataDir: string): string {
  return path.join(dataDir, DATABASE_FILE_NAME);
}

export interface StoreOptions {
  /** The database file; created if missing (its folder must exist). */
  file: string;
  /** The clock, milliseconds since the epoch. Default `Date.now`. */
  now?: () => number;
  /** Join tokens. Default: the shared rules' `randomToken`. Tests inject repeats. */
  newToken?: () => string;
  /** Room ids. Default `crypto.randomUUID`. */
  newId?: () => string;
  /** The schema steps. Tests inject a failing one. */
  migrations?: readonly Migration[];
}

export interface Store {
  file: string;
  rooms: RoomStore;
  getSettings(): HostSettings;
  updateSettings(settings: HostSettings): void;
  /** Closes the database file. Safe to call more than once. */
  close(): void;
}

/** Opens or creates the database. Throws `StoreOpenError` (naming the file) if it can't be used. */
export function openStore(options: StoreOptions): Store {
  const db = openDatabase(options.file, options.migrations);
  let rooms: RoomStore;
  let settings: ReturnType<typeof createSettingsStore>;
  try {
    rooms = createRoomStore(db, {
      now: options.now ?? Date.now,
      newId: options.newId ?? randomUUID,
      newToken: options.newToken ?? randomToken,
    });
    settings = createSettingsStore(db);
  } catch (error) {
    db.close();
    throw error;
  }
  let closed = false;
  return {
    file: options.file,
    rooms,
    getSettings: settings.getSettings,
    updateSettings: settings.updateSettings,
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
