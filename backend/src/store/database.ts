/**
 * Opening `meetings.db` and bringing its schema up to date (#5).
 *
 * This folder is the only place that imports `node:sqlite` or holds SQL. `node:sqlite` is
 * built into Node 24 but not yet marked stable, so keeping it here means a change to its API
 * touches one folder.
 */
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, type Migration } from './migrations.js';

/** How long a write waits for a lock held by another program (a backup tool, an antivirus scan). */
export const BUSY_TIMEOUT_MS = 5000;

/** Opening the database failed. The message names the file and is meant for the person running the server. */
export class StoreOpenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreOpenError';
  }
}

/** SQLite's "file is not a database" result code. */
const SQLITE_NOTADB = 26;

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  return row.user_version;
}

/**
 * Opens (or creates) the database file and runs the migrations it hasn't had yet, each in its
 * own transaction. Refuses, without changing the file, one that isn't a SQLite database or
 * was written by a newer version of the server. On any failure the handle is closed again,
 * so the file can be moved or deleted (Windows keeps open files locked).
 */
export function openDatabase(file: string, migrations: readonly Migration[] = MIGRATIONS): DatabaseSync {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { timeout: BUSY_TIMEOUT_MS });
  } catch (error) {
    throw new StoreOpenError(`Couldn't open the database file "${file}": ${reason(error)}.`);
  }
  try {
    let version: number;
    try {
      version = readVersion(db);
    } catch (error) {
      if ((error as { errcode?: number }).errcode === SQLITE_NOTADB) {
        throw new StoreOpenError(
          `The file "${file}" is not a database this server can read. It was left unchanged; ` +
            'move it away (or restore a backup) and start again.',
        );
      }
      throw new StoreOpenError(`Couldn't open the database file "${file}": ${reason(error)}.`);
    }
    if (version > migrations.length) {
      throw new StoreOpenError(
        `The database file "${file}" was written by a newer version of this server ` +
          `(schema version ${version}; this version knows up to ${migrations.length}). ` +
          'It was left unchanged; update the server to use it.',
      );
    }
    // Rollback journal (SQLite's default), not WAL: while the server is stopped the folder
    // holds just meetings.db, one file to copy or back up. Set explicitly because WAL mode,
    // once set, is stored in the file.
    db.exec('PRAGMA journal_mode = DELETE');
    for (let next = version + 1; next <= migrations.length; next += 1) {
      migrate(db, file, next, migrations[next - 1]);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function migrate(db: DatabaseSync, file: string, version: number, migration: Migration): void {
  try {
    db.exec('BEGIN IMMEDIATE');
    migration(db);
    // PRAGMA takes no parameters; `version` is a loop counter from this file, never input.
    // user_version is part of the transaction, so a rollback restores the old number.
    db.exec(`PRAGMA user_version = ${Math.trunc(version)}`);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // BEGIN itself failed, so there is no transaction to roll back.
    }
    throw new StoreOpenError(
      `Couldn't update the database file "${file}" to schema version ${version}: ${reason(error)}. ` +
        'Nothing was changed.',
    );
  }
}
