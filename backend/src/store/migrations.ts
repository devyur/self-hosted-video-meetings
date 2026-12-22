/**
 * The schema, as numbered steps (#5). `PRAGMA user_version` holds how many have run; on open,
 * `openDatabase` runs the rest in order, each in its own transaction.
 *
 * Never edit a step that has shipped: add a new one at the end. A file at a version higher
 * than this list is long was written by a newer server and is refused.
 */
import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_HOST_SETTINGS } from '../shared/rules.js';

export type Migration = (db: DatabaseSync) => void;

/**
 * Version 1: rooms and the host settings row.
 *
 * The CHECK constraints are a safety net only; input is checked by the shared rules
 * (`checkNewRoom`, `checkHostSettings`) before it gets here. Times are milliseconds since
 * the epoch. `empty_since` is NULL while people are in the room (`RoomLifetime.emptySince`).
 */
const createRoomsAndSettings: Migration = (db) => {
  db.exec(`
    CREATE TABLE rooms (
      id               TEXT    PRIMARY KEY NOT NULL,
      join_token       TEXT    NOT NULL UNIQUE,
      name             TEXT    NOT NULL,
      type             TEXT    NOT NULL CHECK (type IN ('persistent', 'temporary')),
      max_participants INTEGER NOT NULL CHECK (max_participants BETWEEN 2 AND 16),
      password_hash    TEXT,
      created_at       INTEGER NOT NULL,
      empty_since      INTEGER
    ) STRICT;

    CREATE TABLE host_settings (
      id                       INTEGER PRIMARY KEY CHECK (id = 1),
      max_file_bytes           INTEGER NOT NULL CHECK (max_file_bytes > 0),
      room_storage_bytes       INTEGER NOT NULL CHECK (room_storage_bytes > 0),
      total_storage_bytes      INTEGER NOT NULL CHECK (total_storage_bytes > 0),
      default_max_participants INTEGER NOT NULL
        CHECK (default_max_participants BETWEEN 2 AND 16)
    ) STRICT;
  `);
  db.prepare(
    `INSERT INTO host_settings
       (id, max_file_bytes, room_storage_bytes, total_storage_bytes, default_max_participants)
     VALUES (1, ?, ?, ?, ?)`,
  ).run(
    DEFAULT_HOST_SETTINGS.maxFileBytes,
    DEFAULT_HOST_SETTINGS.roomStorageBytes,
    DEFAULT_HOST_SETTINGS.totalStorageBytes,
    DEFAULT_HOST_SETTINGS.defaultMaxParticipants,
  );
};

/** In order: index 0 is version 1. */
export const MIGRATIONS: readonly Migration[] = [createRoomsAndSettings];
