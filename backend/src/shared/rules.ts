/**
 * Meeting rules shared by the server and the frontend's mock backend (#3).
 *
 * Plain functions with no side effects: they never throw and never read the clock. Each
 * check returns either the accepted value or a violation `{ code, message }`, which the
 * caller wraps in its own error type (the mock's `ServiceError`, the server's `ApiError`
 * through `unwrap()` in `../errors.ts`).
 *
 * The rules: display names (up to 60 characters) and chat text (up to 2000), room capacity,
 * file names and upload quotas, new rooms (a name up to 80 characters, 2 to 16 people), host
 * settings (byte limits whole numbers above zero, room storage within total storage, default
 * room size 2 to 16), join tokens, temporary-room timing, and the live-events socket's
 * timings and session grace period. Lengths are measured after
 * trimming. On the server these run after the route's schema has checked the request's shape.
 *
 * This file is loaded by Node (compiled to `dist/shared/rules.js`) and by the browser
 * (through Vite), so it uses only what both have: no imports from outside this folder,
 * no Node built-in modules or Node-only globals. `boundary.test.ts` checks this.
 */

/** Longest display name, after trimming (`openapi.yaml` `DisplayName`). */
export const DISPLAY_NAME_MAX_LENGTH = 60;
/** Longest chat message, after trimming (`openapi.yaml` `ChatMessage.text`). */
export const CHAT_TEXT_MAX_LENGTH = 2000;
/** Longest room name, after trimming (`openapi.yaml` `CreateRoomRequest.name`). */
export const ROOM_NAME_MAX_LENGTH = 80;
/** Longest stored file name (`openapi.yaml` `SharedFile.name`). */
export const FILE_NAME_MAX_LENGTH = 200;
/** Fewest and most people a room can allow (`openapi.yaml` `CreateRoomRequest.maxParticipants`). */
export const MIN_PARTICIPANTS = 2;
export const MAX_PARTICIPANTS = 16;
/** How long a temporary room survives after the last person leaves. */
export const TEMPORARY_ROOM_GRACE_MS = 10 * 60_000;
/** Join-token length and alphabet: no `I`, `O`, `l`, `0` or `1`, so tokens are easy to read out. */
export const TOKEN_LENGTH = 16;
export const TOKEN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/** The error codes these rules produce. Each is a frontend `ServiceErrorCode` and an `openapi.yaml` `ErrorCode`. */
export type RuleErrorCode = 'invalid_input' | 'file_too_large' | 'room_storage_full' | 'total_storage_full' | 'room_full';

export interface RuleViolation {
  code: RuleErrorCode;
  message: string;
}

export type RuleResult<T> = { ok: true; value: T } | { ok: false; error: RuleViolation };

function ok<T>(value: T): RuleResult<T> {
  return { ok: true, value };
}

function fail<T = never>(code: RuleErrorCode, message: string): RuleResult<T> {
  return { ok: false, error: { code, message } };
}

/* ---------- people and chat ---------- */

/** Trims a display name and checks its length. Returns the trimmed name. */
export function checkDisplayName(raw: string): RuleResult<string> {
  const name = raw.trim();
  if (!name) return fail('invalid_input', 'Enter a name so others know who you are.');
  if (name.length > DISPLAY_NAME_MAX_LENGTH) return fail('invalid_input', 'Names can be up to 60 characters.');
  return ok(name);
}

/** Trims a chat message and checks its length. Returns the trimmed text. */
export function checkChatText(raw: string): RuleResult<string> {
  const text = raw.trim();
  if (!text) return fail('invalid_input', 'Messages cannot be empty.');
  if (text.length > CHAT_TEXT_MAX_LENGTH) return fail('invalid_input', 'Messages can be up to 2000 characters.');
  return ok(text);
}

/** The room fields the capacity check needs. */
export interface RoomCapacity {
  name: string;
  maxParticipants: number;
}

/** Whether one more person fits in a room that has `participantCount` people now. */
export function checkRoomCapacity(room: RoomCapacity, participantCount: number): RuleResult<void> {
  if (participantCount >= room.maxParticipants) {
    return fail('room_full', `${room.name} allows ${room.maxParticipants} people and all of them are in the call.`);
  }
  return ok(undefined);
}

/* ---------- files ---------- */

/** Keeps only the base name and strips characters that are unsafe in file paths. */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim();
  return cleaned.slice(0, FILE_NAME_MAX_LENGTH) || 'file';
}

/** The host's storage limits, in bytes. */
export interface StorageLimits {
  maxFileBytes: number;
  roomStorageBytes: number;
  totalStorageBytes: number;
}

/** Bytes already stored, in the room being uploaded to and on the whole host. */
export interface StorageUsage {
  roomUsedBytes: number;
  totalUsedBytes: number;
}

/**
 * Whether a file of `sizeBytes` may be stored. Checked in this order: file size, room
 * storage, total storage. Reaching a limit exactly is allowed.
 */
export function checkUpload(sizeBytes: number, usage: StorageUsage, limits: StorageLimits): RuleResult<void> {
  if (sizeBytes > limits.maxFileBytes) return fail('file_too_large', 'This file is larger than the allowed size.');
  if (usage.roomUsedBytes + sizeBytes > limits.roomStorageBytes) return fail('room_storage_full', "This room's storage is full.");
  if (usage.totalUsedBytes + sizeBytes > limits.totalStorageBytes) return fail('total_storage_full', "The host's storage is full.");
  return ok(undefined);
}

/* ---------- host: rooms and settings ---------- */

export interface NewRoomInput {
  name: string;
  maxParticipants: number;
  password?: string;
}

export interface NewRoom {
  name: string;
  maxParticipants: number;
  /** `null` when the room has no password (none given, or an empty one). */
  password: string | null;
}

/** Checks the host's input for a new room. Returns the trimmed name and the password or `null`. */
export function checkNewRoom(input: NewRoomInput): RuleResult<NewRoom> {
  const name = input.name.trim();
  if (!name) return fail('invalid_input', 'Give the room a name.');
  if (name.length > ROOM_NAME_MAX_LENGTH) {
    return fail('invalid_input', `Room names can be up to ${ROOM_NAME_MAX_LENGTH} characters.`);
  }
  if (
    !Number.isInteger(input.maxParticipants) ||
    input.maxParticipants < MIN_PARTICIPANTS ||
    input.maxParticipants > MAX_PARTICIPANTS
  ) {
    return fail('invalid_input', 'Max people must be a whole number from 2 to 16.');
  }
  return ok({ name, maxParticipants: input.maxParticipants, password: input.password ? input.password : null });
}

export interface HostSettingsInput extends StorageLimits {
  defaultMaxParticipants: number;
}

/**
 * The host settings a new server starts with (spec section 12; changeable in the dashboard):
 * 50 MiB per file (`openapi.yaml` `HostSettings`), 500 MiB per room, 10 GiB in total and
 * rooms for 4 people. The server's new database and the frontend's mock both start from these.
 */
export const DEFAULT_HOST_SETTINGS: Readonly<HostSettingsInput> = Object.freeze({
  maxFileBytes: 50 * 1024 * 1024,
  roomStorageBytes: 500 * 1024 * 1024,
  totalStorageBytes: 10 * 1024 * 1024 * 1024,
  defaultMaxParticipants: 4,
});

/**
 * Checks new host settings (`openapi.yaml` `HostSettings`): the byte limits whole numbers
 * above zero, the default room size a whole number from 2 to 16, and room storage within
 * total storage (equal is allowed).
 */
export function checkHostSettings(settings: HostSettingsInput): RuleResult<void> {
  const bytes = [settings.maxFileBytes, settings.roomStorageBytes, settings.totalStorageBytes];
  if (bytes.some((v) => !Number.isSafeInteger(v) || v <= 0)) {
    return fail('invalid_input', 'Storage limits must be whole numbers above zero.');
  }
  const max = settings.defaultMaxParticipants;
  if (!Number.isInteger(max) || max < MIN_PARTICIPANTS || max > MAX_PARTICIPANTS) {
    return fail(
      'invalid_input',
      `Default max people must be a whole number from ${MIN_PARTICIPANTS} to ${MAX_PARTICIPANTS}.`,
    );
  }
  if (settings.roomStorageBytes > settings.totalStorageBytes) {
    return fail('invalid_input', 'Storage per room cannot be more than total storage.');
  }
  return ok(undefined);
}

/** A new join token: 16 characters from `TOKEN_ALPHABET`. */
export function randomToken(): string {
  const bytes = new Uint8Array(TOKEN_LENGTH);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((b) => TOKEN_ALPHABET[b % TOKEN_ALPHABET.length]).join('');
}

/* ---------- live events socket (`openapi.yaml` `sessionEvents`) ---------- */

/** How long the server waits for the first message, `auth`, before closing with 4001. */
export const SOCKET_AUTH_TIMEOUT_MS = 5_000;
/** How often the client sends `ping` (client side; #10 imports it). */
export const SOCKET_PING_INTERVAL_MS = 20_000;
/** How long the server waits for a `ping`, counted from `ready` and from each ping, before closing with 4008. */
export const SOCKET_PING_TIMEOUT_MS = 60_000;
/**
 * How long a session may go without an authenticated socket (from the join until its first
 * `ready`, and from each time its socket closes until a new `ready`) before it ends as if
 * the person had left.
 */
export const SESSION_GRACE_MS = 30_000;

/* ---------- temporary rooms ---------- */

/** The room fields the temporary-room rules need. `emptySince` is milliseconds, `null` while people are in it. */
export interface RoomLifetime {
  type: 'persistent' | 'temporary';
  emptySince: number | null;
}

/** When a temporary, empty room will be removed (milliseconds); `null` for persistent or occupied rooms. */
export function temporaryRoomExpiresAt(room: RoomLifetime): number | null {
  if (room.type !== 'temporary' || room.emptySince === null) return null;
  return room.emptySince + TEMPORARY_ROOM_GRACE_MS;
}

/** Whether a temporary room has been empty for the whole grace period at `now` (milliseconds). */
export function isTemporaryRoomExpired(room: RoomLifetime, now: number): boolean {
  return room.type === 'temporary' && room.emptySince !== null && now - room.emptySince >= TEMPORARY_ROOM_GRACE_MS;
}
