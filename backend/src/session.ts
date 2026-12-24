/**
 * The session endpoints on the participant port (#7): `GET /api/session`,
 * `PATCH /api/session/me` and `DELETE /api/session`, as `openapi.yaml` (`getSession`,
 * `updateSelf`, `leaveRoom`) and the frontend mock's `MeetingSession` describe them.
 *
 * Each is authorised by the session token from the join response, sent as
 * `Authorization: Bearer <token>`. The token is the only thing that says who the caller is
 * and which room they are in; it is never logged and never sent back.
 *
 * - `GET` and `PATCH` answer 401 `not_in_room` when the token is missing, malformed,
 *   unknown, ended, from before a restart, or its room has been deleted from the store.
 *   `PATCH` checks the token in an `onRequest` hook, before the body is read, so a caller
 *   without a token gets 401 whatever they send, never a 400 about the body.
 * - `DELETE` always answers 204: whoever sends it is out of the room afterwards either way,
 *   and the page-close `keepalive` call can't act on an error. It leaves in an `onRequest`
 *   hook and answers there, before the body is read, so no body or `Content-Type` can turn
 *   it into a 400.
 *
 * Events to the others (`participant-updated`, `participant-left`) come with #8.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError, unwrap } from './errors.js';
import type { ParticipantChanges, ParticipantRecord, ParticipantRegistry } from './participants.js';
import { checkDisplayName } from './shared/rules.js';
import { buildSessionSnapshot } from './snapshot.js';
import type { Store, StoredRoom } from './store/index.js';

export interface SessionRoutesDeps {
  store: Store;
  participants: ParticipantRegistry;
  /** The server's clock, for the room's `emptySince` when the last person leaves. Default `Date.now`. */
  now?: () => number;
}

/** `UpdateSelfRequest`, shape only: the name's length and trimming are `checkDisplayName`'s job. */
const updateSelfBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    displayName: { type: 'string' },
    micOn: { type: 'boolean' },
    camOn: { type: 'boolean' },
  },
} as const;

interface UpdateSelfBody {
  displayName?: string;
  micOn?: boolean;
  camOn?: boolean;
}

/** `Bearer <token>`: the scheme in any case, one token, nothing after it. */
const BEARER = /^bearer[ \t]+(\S+)$/i;

/**
 * The session token in the `Authorization` header, or `undefined` when there is none or it
 * isn't exactly `Bearer <token>`. Never read from the query string.
 */
export function sessionTokenOf(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  if (typeof header !== 'string') return undefined;
  return BEARER.exec(header.trim())?.[1];
}

interface Caller {
  sessionToken: string;
  room: StoredRoom;
  participant: ParticipantRecord;
}

export function registerSessionRoutes(app: FastifyInstance, deps: SessionRoutesDeps): void {
  const { store, participants } = deps;
  const now = deps.now ?? Date.now;

  /** Who is calling, or 401 `not_in_room`. Synchronous, so callers can act on it at once. */
  const caller = (request: FastifyRequest): Caller => {
    const sessionToken = sessionTokenOf(request);
    const found = sessionToken === undefined ? undefined : participants.findBySessionToken(sessionToken);
    // A room deleted from the store (by the host, #17) ends its sessions, even while the
    // registry still lists the people in it.
    const room = found && store.rooms.getById(found.roomId);
    if (!sessionToken || !found || !room) throw new ApiError('not_in_room');
    return { sessionToken, room, participant: found.participant };
  };

  app.get('/api/session', async (request, reply) => {
    const { room, participant } = caller(request);
    // The snapshot holds the join link and who is in the room: no cache may keep it.
    reply.header('cache-control', 'no-store');
    return buildSessionSnapshot({
      room,
      selfId: participant.id,
      participants,
      settings: store.getSettings(),
      request,
    });
  });

  app.patch<{ Body: UpdateSelfBody }>(
    '/api/session/me',
    {
      // Before the body is parsed or validated: without a valid token, nothing about the
      // body is looked at.
      onRequest: async (request) => {
        caller(request);
      },
      schema: { body: updateSelfBody },
    },
    async (request, reply) => {
      const body = request.body;
      // Checked again: the person may have left while the body arrived.
      const { sessionToken } = caller(request);
      const changes: ParticipantChanges = {};
      // The name is checked before anything changes, so a bad name with a valid micOn
      // changes nothing at all.
      if (body.displayName !== undefined) changes.displayName = unwrap(checkDisplayName(body.displayName));
      if (body.micOn !== undefined) changes.micOn = body.micOn;
      if (body.camOn !== undefined) changes.camOn = body.camOn;
      participants.update(sessionToken, changes);
      return reply.code(204).send();
    },
  );

  /**
   * The leave itself. Run in the route's `onRequest` hook, which answers there, so the body
   * is never read: whatever `Content-Type` or body the call carries (an empty JSON body, a
   * page-close `keepalive` request, `not json`), the answer is 204.
   */
  const leave = (request: FastifyRequest): void => {
    const sessionToken = sessionTokenOf(request);
    const found = sessionToken === undefined ? undefined : participants.findBySessionToken(sessionToken);
    // From the lookup to the removal there is no `await`, so two leaves with the same token
    // can't both get here: the second finds nobody and changes nothing.
    if (sessionToken === undefined || !found) return;
    // Written before the person is removed, so if the write fails they are still in the
    // room with a working token, and a retry can leave. `false` (the room was deleted from
    // the store) is fine: there is nothing to mark.
    if (participants.count(found.roomId) === 1) store.rooms.setEmptySince(found.roomId, now());
    participants.remove(sessionToken);
  };

  app.delete(
    '/api/session',
    {
      onRequest: async (request, reply) => {
        leave(request);
        return reply.code(204).send();
      },
    },
    // Never reached: the hook has answered. Kept so the route exists and still answers 204.
    async (_request, reply) => reply.code(204).send(),
  );
}
