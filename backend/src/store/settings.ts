/**
 * The host settings row in `meetings.db` (#5). A new database starts with the shared rules'
 * `DEFAULT_HOST_SETTINGS` (inserted by migration 1). Input is checked by `checkHostSettings`
 * before it gets here (#18).
 */
import type { DatabaseSync } from 'node:sqlite';
import type { HostSettingsInput } from '../shared/rules.js';

/** `openapi.yaml` `HostSettings`. Byte counts above 2^31 are fine: they are plain numbers up to 2^53. */
export type HostSettings = HostSettingsInput;

export interface SettingsStore {
  getSettings(): HostSettings;
  /** Replaces all four values. */
  updateSettings(settings: HostSettings): void;
}

interface SettingsRow {
  max_file_bytes: number;
  room_storage_bytes: number;
  total_storage_bytes: number;
  default_max_participants: number;
}

export function createSettingsStore(db: DatabaseSync): SettingsStore {
  const select = db.prepare(
    `SELECT max_file_bytes, room_storage_bytes, total_storage_bytes, default_max_participants
       FROM host_settings WHERE id = 1`,
  );
  const update = db.prepare(
    `UPDATE host_settings
        SET max_file_bytes = ?, room_storage_bytes = ?, total_storage_bytes = ?, default_max_participants = ?
      WHERE id = 1`,
  );
  return {
    getSettings() {
      const row = select.get() as SettingsRow | undefined;
      if (!row) throw new Error('The host_settings row is missing from the database.');
      return {
        maxFileBytes: row.max_file_bytes,
        roomStorageBytes: row.room_storage_bytes,
        totalStorageBytes: row.total_storage_bytes,
        defaultMaxParticipants: row.default_max_participants,
      };
    },
    updateSettings(settings) {
      update.run(
        settings.maxFileBytes,
        settings.roomStorageBytes,
        settings.totalStorageBytes,
        settings.defaultMaxParticipants,
      );
    },
  };
}
