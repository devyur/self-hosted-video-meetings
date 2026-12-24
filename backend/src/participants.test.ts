import { describe, expect, it } from 'vitest';
import { createParticipantRegistry, newSessionToken, SESSION_TOKEN_BYTES } from './participants.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const alex = { displayName: 'Alex', micOn: true, camOn: false };
const sam = { displayName: 'Sam', micOn: false, camOn: true };

describe('participant registry', () => {
  it('starts empty: count 0 and an empty list for any room', () => {
    const registry = createParticipantRegistry();
    expect(registry.count('room-1')).toBe(0);
    expect(registry.list('room-1')).toEqual([]);
  });

  it('adds people per room, counts them and lists them in join order', () => {
    const registry = createParticipantRegistry();
    const a = registry.add('room-1', alex);
    const s = registry.add('room-1', sam);
    registry.add('room-2', { displayName: 'Robin', micOn: true, camOn: true });

    expect(a.participant).toEqual({ id: a.participant.id, ...alex });
    expect(registry.count('room-1')).toBe(2);
    expect(registry.count('room-2')).toBe(1);
    expect(registry.list('room-1')).toEqual([a.participant, s.participant]);
    expect(registry.list('room-2').map((p) => p.displayName)).toEqual(['Robin']);
  });

  it('gives random UUID ids, different for two people with the same name', () => {
    const registry = createParticipantRegistry();
    const first = registry.add('room-1', alex).participant;
    const second = registry.add('room-1', alex).participant;
    expect(first.id).toMatch(UUID);
    expect(second.id).toMatch(UUID);
    expect(first.id).not.toBe(second.id);
  });

  it('finds the room and person by session token, exactly', () => {
    const registry = createParticipantRegistry();
    const { participant, sessionToken } = registry.add('room-1', alex);
    expect(registry.findBySessionToken(sessionToken)).toEqual({ roomId: 'room-1', participant });
    expect(registry.findBySessionToken(sessionToken.slice(1))).toBeUndefined();
    expect(registry.findBySessionToken(`${sessionToken}x`)).toBeUndefined();
    expect(registry.findBySessionToken(participant.id)).toBeUndefined();
    expect(registry.findBySessionToken('')).toBeUndefined();
    expect(registry.findBySessionToken('__proto__')).toBeUndefined();
  });

  it('returns copies, so changing a returned record changes nothing inside', () => {
    const registry = createParticipantRegistry();
    const { participant, sessionToken } = registry.add('room-1', alex);
    participant.displayName = 'Changed';
    registry.list('room-1')[0].micOn = false;
    registry.findBySessionToken(sessionToken)!.participant.camOn = true;
    expect(registry.list('room-1')).toEqual([{ id: participant.id, ...alex }]);
  });

  it('issues a new token if the generator repeats one', () => {
    const tokens = ['same', 'same', 'other'];
    const registry = createParticipantRegistry({ newSessionToken: () => tokens.shift()! });
    const first = registry.add('room-1', alex);
    const second = registry.add('room-1', sam);
    expect([first.sessionToken, second.sessionToken]).toEqual(['same', 'other']);
    expect(registry.findBySessionToken('same')?.participant.displayName).toBe('Alex');
  });

  it('a new registry (a restart) knows none of the earlier tokens', () => {
    const before = createParticipantRegistry();
    const { sessionToken } = before.add('room-1', alex);
    const after = createParticipantRegistry();
    expect(after.findBySessionToken(sessionToken)).toBeUndefined();
    expect(after.count('room-1')).toBe(0);
  });
});

describe('session tokens', () => {
  it('are 32 random bytes as base64url (43 characters), different every time', () => {
    expect(SESSION_TOKEN_BYTES).toBeGreaterThanOrEqual(32);
    const tokens = new Set(Array.from({ length: 200 }, () => newSessionToken()));
    expect(tokens.size).toBe(200);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    }
  });

  it('the registry issues them by default, never equal to the participant id', () => {
    const registry = createParticipantRegistry();
    const { participant, sessionToken } = registry.add('room-1', alex);
    expect(sessionToken).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(sessionToken).not.toBe(participant.id);
    expect(sessionToken).not.toContain(participant.id);
  });
});
