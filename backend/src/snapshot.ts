/**
 * The meeting screen's `SessionSnapshot` (`openapi.yaml`), built in one place for both the
 * join response (#6, `src/rooms.ts`) and `GET /api/session` (#7, `src/session.ts`), so the
 * two can't drift.
 *
 * Everything comes from the state at the time of the call: the room as it is in the store
 * now, the people in it now, and the host settings now (storage limit, file size).
 */
import type { FastifyRequest } from 'fastify';
import type { ParticipantRecord, ParticipantRegistry } from './participants.js';
import type { HostSettings, StoredRoom } from './store/index.js';

/** A `Host` header that is only a host name or IPv4 address and an optional port. */
const PLAIN_HOST = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*(?::[0-9]{1,5})?$/;

/**
 * The room's invite link, `<scheme>://<host>/r/<joinToken>`, for now built from the address
 * the participant used (interim, #6): the request's `Host` header, with `https` when
 * `X-Forwarded-Proto` is `https` (as `tailscale serve` sends) and `http` otherwise. A `Host`
 * that isn't a plain `host[:port]` is not copied into the link; the participant port's own
 * `http://127.0.0.1:<port>` is used instead. #21 replaces this function with one that uses
 * the PC's Tailscale address.
 */
export function joinUrlFor(request: FastifyRequest, joinToken: string): string {
  const host = request.headers.host;
  if (typeof host === 'string' && PLAIN_HOST.test(host)) {
    const forwarded = request.headers['x-forwarded-proto'];
    const scheme = typeof forwarded === 'string' && forwarded.trim().toLowerCase() === 'https' ? 'https' : 'http';
    return `${scheme}://${host}/r/${joinToken}`;
  }
  return `http://127.0.0.1:${request.socket.localPort}/r/${joinToken}`;
}

/**
 * `openapi.yaml` `Participant` as `selfId` sees it: in the snapshot, and in the
 * `participant-joined` and `participant-updated` events (`src/events.ts`), so the two can't
 * differ.
 */
export function toParticipant(record: ParticipantRecord, selfId: string) {
  return {
    id: record.id,
    displayName: record.displayName,
    micOn: record.micOn,
    camOn: record.camOn,
    isSelf: record.id === selfId,
  };
}

export interface SnapshotInput {
  /** The room as it is in the store now. */
  room: StoredRoom;
  /** The caller's participant id. */
  selfId: string;
  participants: ParticipantRegistry;
  /**
   * The host settings now (`store.getSettings()`). Passed in rather than read here, so the
   * join can read them before it adds the person: a failed read then changes nothing.
   */
  settings: HostSettings;
  /** For `joinUrl`. */
  request: FastifyRequest;
}

/**
 * The snapshot of `room` as `selfId` sees it. Chat, files and storage use are empty until
 * #11 and #12, and there is no active speaker until #27.
 */
export function buildSessionSnapshot({ room, selfId, participants, settings, request }: SnapshotInput) {
  return {
    roomId: room.id,
    roomName: room.name,
    roomType: room.type,
    hasPassword: room.hasPassword,
    maxParticipants: room.maxParticipants,
    joinUrl: joinUrlFor(request, room.joinToken),
    selfId,
    participants: participants.list(room.id).map((record) => toParticipant(record, selfId)),
    activeSpeakerId: null,
    messages: [],
    files: [],
    storage: { usedBytes: 0, limitBytes: settings.roomStorageBytes },
    maxFileBytes: settings.maxFileBytes,
    connection: { state: 'connected', quality: 'good', latencyMs: null, packetLossPct: null },
  };
}
