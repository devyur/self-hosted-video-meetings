import { describe, expect, it } from 'vitest';
import {
  CHAT_TEXT_MAX_LENGTH,
  DEFAULT_HOST_SETTINGS,
  DISPLAY_NAME_MAX_LENGTH,
  FILE_NAME_MAX_LENGTH,
  MAX_PARTICIPANTS,
  MIN_PARTICIPANTS,
  ROOM_NAME_MAX_LENGTH,
  TEMPORARY_ROOM_GRACE_MS,
  SESSION_GRACE_MS,
  SOCKET_AUTH_TIMEOUT_MS,
  SOCKET_PING_INTERVAL_MS,
  SOCKET_PING_TIMEOUT_MS,
  TOKEN_ALPHABET,
  checkChatText,
  checkDisplayName,
  checkHostSettings,
  checkNewRoom,
  checkRoomCapacity,
  checkUpload,
  isTemporaryRoomExpired,
  randomToken,
  sanitizeFileName,
  temporaryRoomExpiresAt,
  type RuleResult,
} from './rules.js';

function invalid(message: string): RuleResult<never> {
  return { ok: false, error: { code: 'invalid_input', message } };
}

describe('limits', () => {
  it('match openapi.yaml', () => {
    expect(DISPLAY_NAME_MAX_LENGTH).toBe(60);
    expect(CHAT_TEXT_MAX_LENGTH).toBe(2000);
    expect(FILE_NAME_MAX_LENGTH).toBe(200);
    expect(ROOM_NAME_MAX_LENGTH).toBe(80);
    expect(MIN_PARTICIPANTS).toBe(2);
    expect(MAX_PARTICIPANTS).toBe(16);
    expect(TEMPORARY_ROOM_GRACE_MS).toBe(10 * 60 * 1000);
  });

  it('socket timings match openapi.yaml sessionEvents', () => {
    expect(SOCKET_AUTH_TIMEOUT_MS).toBe(5_000);
    expect(SOCKET_PING_INTERVAL_MS).toBe(20_000);
    expect(SOCKET_PING_TIMEOUT_MS).toBe(60_000);
    expect(SESSION_GRACE_MS).toBe(30_000);
    // The client pings well inside the server's timeout, so one late ping doesn't drop it.
    expect(SOCKET_PING_TIMEOUT_MS).toBeGreaterThanOrEqual(2 * SOCKET_PING_INTERVAL_MS);
  });
});

describe('checkDisplayName', () => {
  const blank = invalid('Enter a name so others know who you are.');
  const tooLong = invalid('Names can be up to 60 characters.');

  it('trims the name', () => {
    expect(checkDisplayName('  Ana  ')).toEqual({ ok: true, value: 'Ana' });
  });

  it('refuses an empty or blank name', () => {
    expect(checkDisplayName('')).toEqual(blank);
    expect(checkDisplayName('   ')).toEqual(blank);
  });

  it('accepts 60 characters and refuses 61', () => {
    expect(checkDisplayName('a'.repeat(60))).toEqual({ ok: true, value: 'a'.repeat(60) });
    expect(checkDisplayName('a'.repeat(61))).toEqual(tooLong);
  });

  it('measures the length after trimming', () => {
    expect(checkDisplayName(` ${'a'.repeat(60)} `)).toEqual({ ok: true, value: 'a'.repeat(60) });
  });
});

describe('checkChatText', () => {
  it('trims the text', () => {
    expect(checkChatText('  hello \n')).toEqual({ ok: true, value: 'hello' });
  });

  it('refuses blank text', () => {
    expect(checkChatText('')).toEqual(invalid('Messages cannot be empty.'));
    expect(checkChatText(' \n\t ')).toEqual(invalid('Messages cannot be empty.'));
  });

  it('accepts 2000 characters and refuses 2001', () => {
    expect(checkChatText('x'.repeat(2000))).toEqual({ ok: true, value: 'x'.repeat(2000) });
    expect(checkChatText('x'.repeat(2001))).toEqual(invalid('Messages can be up to 2000 characters.'));
  });
});

describe('sanitizeFileName', () => {
  it('keeps only the base name', () => {
    expect(sanitizeFileName('..\\..\\Windows\\evil.exe')).toBe('evil.exe');
    expect(sanitizeFileName('C:\\Users\\x\\report.pdf')).toBe('report.pdf');
  });

  it('replaces characters unsafe in paths', () => {
    expect(sanitizeFileName('a/b/c:d?.txt')).toBe('c_d_.txt');
    expect(sanitizeFileName('a<b>c"d|e*f.txt')).toBe('a_b_c_d_e_f.txt');
    expect(sanitizeFileName('bad\u0001name\u001f.txt')).toBe('bad_name_.txt');
  });

  it('removes leading dots', () => {
    expect(sanitizeFileName('.env')).toBe('env');
  });

  it('falls back to "file" when nothing is left', () => {
    expect(sanitizeFileName('...')).toBe('file');
    expect(sanitizeFileName('')).toBe('file');
  });

  it('cuts long names to 200 characters', () => {
    const result = sanitizeFileName('n'.repeat(250));
    expect(result).toBe('n'.repeat(200));
  });
});

describe('checkUpload', () => {
  const limits = { maxFileBytes: 100, roomStorageBytes: 500, totalStorageBytes: 1000 };
  const empty = { roomUsedBytes: 0, totalUsedBytes: 0 };

  it('allows a file exactly at each limit', () => {
    expect(checkUpload(100, empty, limits)).toEqual({ ok: true, value: undefined });
    expect(checkUpload(100, { roomUsedBytes: 400, totalUsedBytes: 400 }, limits).ok).toBe(true);
    expect(checkUpload(100, { roomUsedBytes: 0, totalUsedBytes: 900 }, limits).ok).toBe(true);
  });

  it('refuses one byte over each limit with its code', () => {
    expect(checkUpload(101, empty, limits)).toEqual({
      ok: false,
      error: { code: 'file_too_large', message: 'This file is larger than the allowed size.' },
    });
    expect(checkUpload(100, { roomUsedBytes: 401, totalUsedBytes: 401 }, limits)).toEqual({
      ok: false,
      error: { code: 'room_storage_full', message: "This room's storage is full." },
    });
    expect(checkUpload(100, { roomUsedBytes: 0, totalUsedBytes: 901 }, limits)).toEqual({
      ok: false,
      error: { code: 'total_storage_full', message: "The host's storage is full." },
    });
  });

  it('reports the file size first, then room storage, then total storage', () => {
    const full = { roomUsedBytes: 500, totalUsedBytes: 1000 };
    const breaksAll = checkUpload(101, full, limits);
    expect(breaksAll.ok || breaksAll.error.code).toBe('file_too_large');
    const breaksRoomAndTotal = checkUpload(1, full, limits);
    expect(breaksRoomAndTotal.ok || breaksRoomAndTotal.error.code).toBe('room_storage_full');
  });
});

describe('checkRoomCapacity', () => {
  const room = { name: 'Weekly sync', maxParticipants: 4 };

  it('allows a person in while there is space', () => {
    expect(checkRoomCapacity(room, 3)).toEqual({ ok: true, value: undefined });
  });

  it('refuses when the room is at its maximum', () => {
    expect(checkRoomCapacity(room, 4)).toEqual({
      ok: false,
      error: { code: 'room_full', message: 'Weekly sync allows 4 people and all of them are in the call.' },
    });
  });
});

describe('checkNewRoom', () => {
  const maxMessage = invalid('Max people must be a whole number from 2 to 16.');

  it('trims the name and refuses a blank one', () => {
    expect(checkNewRoom({ name: '  Standup ', maxParticipants: 4 })).toEqual({
      ok: true,
      value: { name: 'Standup', maxParticipants: 4, password: null },
    });
    expect(checkNewRoom({ name: '   ', maxParticipants: 4 })).toEqual(invalid('Give the room a name.'));
  });

  it('accepts 2 to 16 people and refuses anything else', () => {
    expect(checkNewRoom({ name: 'A', maxParticipants: 2 }).ok).toBe(true);
    expect(checkNewRoom({ name: 'A', maxParticipants: 16 }).ok).toBe(true);
    for (const max of [1, 17, 2.5, Number.NaN]) {
      expect(checkNewRoom({ name: 'A', maxParticipants: max })).toEqual(maxMessage);
    }
  });

  it('accepts a name of 80 characters after trimming and refuses 81', () => {
    expect(checkNewRoom({ name: ` ${'r'.repeat(80)} `, maxParticipants: 4 })).toMatchObject({
      ok: true,
      value: { name: 'r'.repeat(80) },
    });
    expect(checkNewRoom({ name: 'r'.repeat(81), maxParticipants: 4 })).toEqual(
      invalid('Room names can be up to 80 characters.'),
    );
  });

  it('turns an empty password into no password and keeps a real one', () => {
    expect(checkNewRoom({ name: 'A', maxParticipants: 4, password: '' })).toMatchObject({ value: { password: null } });
    expect(checkNewRoom({ name: 'A', maxParticipants: 4, password: 'pw' })).toMatchObject({ value: { password: 'pw' } });
  });
});

describe('checkHostSettings', () => {
  const good = { maxFileBytes: 10, roomStorageBytes: 100, totalStorageBytes: 1000, defaultMaxParticipants: 8 };
  const badBytes = invalid('Storage limits must be whole numbers above zero.');
  const badDefaultMax = invalid('Default max people must be a whole number from 2 to 16.');
  const accepted = { ok: true, value: undefined };

  it('accepts good settings', () => {
    expect(checkHostSettings(good)).toEqual(accepted);
  });

  it('accepts the defaults, which are 50 MiB per file, 500 MiB per room, 10 GiB in total and 4 people', () => {
    expect(DEFAULT_HOST_SETTINGS).toEqual({
      maxFileBytes: 52_428_800,
      roomStorageBytes: 524_288_000,
      totalStorageBytes: 10_737_418_240,
      defaultMaxParticipants: 4,
    });
    expect(Object.isFrozen(DEFAULT_HOST_SETTINGS)).toBe(true);
    expect(checkHostSettings(DEFAULT_HOST_SETTINGS)).toEqual(accepted);
  });

  it('refuses byte limits that are not whole numbers above zero', () => {
    const fields = ['maxFileBytes', 'roomStorageBytes', 'totalStorageBytes'] as const;
    for (const field of fields) {
      for (const bad of [1.5, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
        expect(checkHostSettings({ ...good, [field]: bad }), `${field} = ${bad}`).toEqual(badBytes);
      }
    }
  });

  it('accepts byte limits from 1 to 10 GiB', () => {
    const tenGiB = 10 * 1024 ** 3;
    expect(checkHostSettings({ ...good, maxFileBytes: 1, roomStorageBytes: 1, totalStorageBytes: 1 })).toEqual(accepted);
    expect(checkHostSettings({ ...good, maxFileBytes: tenGiB, roomStorageBytes: tenGiB, totalStorageBytes: tenGiB })).toEqual(
      accepted,
    );
  });

  it('refuses a default room size that is not a whole number from 2 to 16', () => {
    for (const bad of [1, 17, 2.5, Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
      expect(checkHostSettings({ ...good, defaultMaxParticipants: bad }), String(bad)).toEqual(badDefaultMax);
    }
    expect(checkHostSettings({ ...good, defaultMaxParticipants: 2 })).toEqual(accepted);
    expect(checkHostSettings({ ...good, defaultMaxParticipants: 16 })).toEqual(accepted);
  });

  it('refuses room storage above total storage and accepts it equal', () => {
    expect(checkHostSettings({ ...good, roomStorageBytes: 1001 })).toEqual(
      invalid('Storage per room cannot be more than total storage.'),
    );
    expect(checkHostSettings({ ...good, roomStorageBytes: 1000 })).toEqual(accepted);
  });
});

describe('temporary rooms', () => {
  const emptySince = 1_000_000;

  it('never expires a persistent room', () => {
    const room = { type: 'persistent' as const, emptySince };
    expect(isTemporaryRoomExpired(room, emptySince + TEMPORARY_ROOM_GRACE_MS * 100)).toBe(false);
    expect(temporaryRoomExpiresAt(room)).toBeNull();
  });

  it('never expires a temporary room with people in it', () => {
    const room = { type: 'temporary' as const, emptySince: null };
    expect(isTemporaryRoomExpired(room, Number.MAX_SAFE_INTEGER)).toBe(false);
    expect(temporaryRoomExpiresAt(room)).toBeNull();
  });

  it('expires a temporary room at exactly the grace period, not a millisecond before', () => {
    const room = { type: 'temporary' as const, emptySince };
    expect(isTemporaryRoomExpired(room, emptySince + TEMPORARY_ROOM_GRACE_MS - 1)).toBe(false);
    expect(isTemporaryRoomExpired(room, emptySince + TEMPORARY_ROOM_GRACE_MS)).toBe(true);
  });

  it('says it expires 10 minutes after it became empty', () => {
    expect(temporaryRoomExpiresAt({ type: 'temporary', emptySince })).toBe(emptySince + 10 * 60_000);
  });
});

describe('randomToken', () => {
  it('is 16 characters from the alphabet and matches the openapi join-token pattern', () => {
    // A-Z without I and O, a-z without l, digits 2-9: no characters that are easy to confuse.
    expect(TOKEN_ALPHABET).toBe('ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789');
    expect(TOKEN_ALPHABET).toHaveLength(57);
    for (let i = 0; i < 50; i += 1) {
      const token = randomToken();
      expect(token).toHaveLength(16);
      expect([...token].every((c) => TOKEN_ALPHABET.includes(c))).toBe(true);
      expect(token).toMatch(/^[A-Za-z0-9]+$/);
    }
  });

  it('does not repeat itself', () => {
    const tokens = new Set(Array.from({ length: 1000 }, () => randomToken()));
    expect(tokens.size).toBe(1000);
  });
});
