/**
 * Room preview and joining on the participant port (#6): `GET /api/rooms/{joinToken}` and
 * `POST /api/rooms/{joinToken}/join`, as `openapi.yaml` (`getRoomPreview`, `joinRoom`) and
 * the frontend mock's `join()` describe them.
 *
 * Joining checks, in this order (the order stays here, not in the shared rules, to match the
 * mock): body shape (400, by the route schema, before the handler runs), the room exists
 * (404), the display name (400), the password (403), capacity (409). The password comes
 * before capacity so that someone without it can't learn whether the room is full.
 *
 * The password check is async (scrypt, ~100 ms). Everything after it - looking the room up
 * again, the capacity check, the store write and adding the person - runs without an
 * `await`, so two joins racing for the last seat can't both get it.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError, unwrap } from './errors.js';
import type { ParticipantRecord, ParticipantRegistry } from './participants.js';
import { checkDisplayName, checkRoomCapacity } from './shared/rules.js';
import type { Store, StoredRoom } from './store/index.js';

export interface RoomRoutesDeps {
  store: Store;
  participants: ParticipantRegistry;
}

/**
 * The token is plain text here on purpose: its pattern and length (`openapi.yaml`
 * `JoinToken`) are not checked by the schema, so a malformed token gets the same 404 as an
 * unknown one, never a 400, and a probe learns nothing about what tokens look like.
 */
export const joinTokenParams = {
  type: 'object',
  required: ['joinToken'],
  additionalProperties: false,
  properties: { joinToken: { type: 'string' } },
} as const;

/** `JoinRequest`, shape only (#4): lengths and trimming are `checkDisplayName`'s job. */
const joinBody = {
  type: 'object',
  required: ['displayName', 'micOn', 'camOn'],
  additionalProperties: false,
  properties: {
    displayName: { type: 'string' },
    password: { type: 'string' },
    micOn: { type: 'boolean' },
    camOn: { type: 'boolean' },
  },
} as const;

/** `RoomPreview`. Also a response schema, so nothing else (names, ids) can slip into it. */
const previewResponse = {
  type: 'object',
  required: ['roomId', 'name', 'type', 'participantCount', 'maxParticipants', 'passwordRequired'],
  additionalProperties: false,
  properties: {
    roomId: { type: 'string' },
    name: { type: 'string' },
    type: { type: 'string', enum: ['persistent', 'temporary'] },
    participantCount: { type: 'integer' },
    maxParticipants: { type: 'integer' },
    passwordRequired: { type: 'boolean' },
  },
} as const;

interface JoinTokenParams {
  joinToken: string;
}

interface JoinBody {
  displayName: string;
  password?: string;
  micOn: boolean;
  camOn: boolean;
}

/** `openapi.yaml` `MediaConfig`. */
export interface MediaConfig {
  iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
  iceTransportPolicy: 'all' | 'relay';
  maxVideoBitrateKbps: number;
}

/**
 * How participants connect audio and video. With Tailscale the media server is reached
 * directly, so there are no STUN/TURN servers. The real values come with #24, which
 * changes only this function.
 */
export function mediaConfig(): MediaConfig {
  return { iceServers: [], iceTransportPolicy: 'all', maxVideoBitrateKbps: 1500 };
}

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

function toParticipant(record: ParticipantRecord, selfId: string) {
  return {
    id: record.id,
    displayName: record.displayName,
    micOn: record.micOn,
    camOn: record.camOn,
    isSelf: record.id === selfId,
  };
}

export function registerRoomRoutes(app: FastifyInstance, { store, participants }: RoomRoutesDeps): void {
  const roomByToken = (joinToken: string): StoredRoom => {
    const room = store.rooms.getByJoinToken(joinToken);
    if (!room) throw new ApiError('not_found');
    return room;
  };

  app.get<{ Params: JoinTokenParams }>(
    '/api/rooms/:joinToken',
    { schema: { params: joinTokenParams, response: { 200: previewResponse } } },
    async (request) => {
      const room = roomByToken(request.params.joinToken);
      return {
        roomId: room.id,
        name: room.name,
        type: room.type,
        participantCount: participants.count(room.id),
        maxParticipants: room.maxParticipants,
        passwordRequired: room.hasPassword,
      };
    },
  );

  app.post<{ Params: JoinTokenParams; Body: JoinBody }>(
    '/api/rooms/:joinToken/join',
    { schema: { params: joinTokenParams, body: joinBody } },
    async (request, reply) => {
      const { joinToken } = request.params;
      const body = request.body;

      const found = roomByToken(joinToken);
      const displayName = unwrap(checkDisplayName(body.displayName));
      // A room without a password ignores whatever is sent, and no hash is computed.
      const passwordOk = found.hasPassword ? await store.rooms.verifyRoomPassword(found.id, body.password) : true;

      // From here to the end there is no `await`: the room is looked up again (it may have
      // been deleted while the password was checked), and the seat is counted and taken in
      // one step.
      const room = store.rooms.getById(found.id);
      if (!room) throw new ApiError('not_found');
      if (!passwordOk) throw new ApiError('wrong_password', "That password doesn't match.");
      unwrap(checkRoomCapacity(room, participants.count(room.id)));
      const settings = store.getSettings();
      // Written before the person is added, so a failed write leaves the room as it was.
      store.rooms.setEmptySince(room.id, null);
      const { participant, sessionToken } = participants.add(room.id, {
        displayName,
        micOn: body.micOn,
        camOn: body.camOn,
      });

      reply.code(201);
      // The body holds a bearer token: no cache may keep it.
      reply.header('cache-control', 'no-store');
      return {
        sessionToken,
        session: {
          roomId: room.id,
          roomName: room.name,
          roomType: room.type,
          hasPassword: room.hasPassword,
          maxParticipants: room.maxParticipants,
          joinUrl: joinUrlFor(request, room.joinToken),
          selfId: participant.id,
          participants: participants.list(room.id).map((record) => toParticipant(record, participant.id)),
          activeSpeakerId: null,
          messages: [],
          files: [],
          storage: { usedBytes: 0, limitBytes: settings.roomStorageBytes },
          maxFileBytes: settings.maxFileBytes,
          connection: { state: 'connected', quality: 'good', latencyMs: null, packetLossPct: null },
        },
        media: mediaConfig(),
      };
    },
  );
}
