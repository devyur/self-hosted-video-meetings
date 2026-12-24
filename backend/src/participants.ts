/**
 * The people in each room right now (#6). Kept in memory only, never in `meetings.db`: a
 * restart empties every room, and session tokens issued before it are no longer found.
 *
 * One registry per running server, reachable as `RunningServer.participants`. Joining (#6)
 * adds people; the session endpoints (#7) and the WebSocket (#8) look them up by their
 * session token.
 *
 * Session tokens are 32 random bytes from `node:crypto`, base64url (43 characters), and
 * contain nothing derived from the room, its join token or the participant's id. They are
 * returned only in the join response and are never logged.
 */
import { randomBytes, randomUUID } from 'node:crypto';

/** Bytes of randomness in a session token. */
export const SESSION_TOKEN_BYTES = 32;

/** A person in a room, as the server keeps them. */
export interface ParticipantRecord {
  /** `crypto.randomUUID()`. The API's participant `id` and the snapshot's `selfId`. */
  id: string;
  /** Already trimmed and checked by `checkDisplayName`. */
  displayName: string;
  micOn: boolean;
  camOn: boolean;
}

export interface NewParticipant {
  displayName: string;
  micOn: boolean;
  camOn: boolean;
}

export interface SessionLookup {
  roomId: string;
  participant: ParticipantRecord;
}

export interface ParticipantRegistry {
  /** Adds a person to a room (last in join order) and issues their session token. */
  add(roomId: string, person: NewParticipant): { participant: ParticipantRecord; sessionToken: string };
  /** How many people are in the room now; 0 for a room nobody has joined. */
  count(roomId: string): number;
  /** Everyone in the room, in join order. Copies: changing them changes nothing here. */
  list(roomId: string): ParticipantRecord[];
  /** The room and person a session token belongs to, or `undefined`. Exact match only. */
  findBySessionToken(sessionToken: string): SessionLookup | undefined;
}

export interface ParticipantRegistryOptions {
  /** Participant ids. Default `crypto.randomUUID`. */
  newId?: () => string;
  /** Session tokens. Default: `SESSION_TOKEN_BYTES` random bytes, base64url. */
  newSessionToken?: () => string;
}

export function newSessionToken(): string {
  return randomBytes(SESSION_TOKEN_BYTES).toString('base64url');
}

export function createParticipantRegistry(options: ParticipantRegistryOptions = {}): ParticipantRegistry {
  const newId = options.newId ?? randomUUID;
  const issueToken = options.newSessionToken ?? newSessionToken;
  // Maps keep insertion order, so each room's map lists people in join order.
  const rooms = new Map<string, Map<string, ParticipantRecord>>();
  const sessions = new Map<string, { roomId: string; participantId: string }>();

  const copy = (record: ParticipantRecord): ParticipantRecord => ({ ...record });

  return {
    add(roomId, person) {
      const participant: ParticipantRecord = {
        id: newId(),
        displayName: person.displayName,
        micOn: person.micOn,
        camOn: person.camOn,
      };
      let sessionToken = issueToken();
      // 256 random bits never repeat in practice; the loop only guards an injected generator.
      while (sessions.has(sessionToken)) sessionToken = issueToken();

      let people = rooms.get(roomId);
      if (!people) {
        people = new Map();
        rooms.set(roomId, people);
      }
      people.set(participant.id, participant);
      sessions.set(sessionToken, { roomId, participantId: participant.id });
      return { participant: copy(participant), sessionToken };
    },
    count(roomId) {
      return rooms.get(roomId)?.size ?? 0;
    },
    list(roomId) {
      return [...(rooms.get(roomId)?.values() ?? [])].map(copy);
    },
    findBySessionToken(sessionToken) {
      if (typeof sessionToken !== 'string') return undefined;
      const session = sessions.get(sessionToken);
      const participant = session && rooms.get(session.roomId)?.get(session.participantId);
      return session && participant ? { roomId: session.roomId, participant: copy(participant) } : undefined;
    },
  };
}
