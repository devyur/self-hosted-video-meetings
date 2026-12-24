import type { MeetingSession, RoomsService } from '../MeetingServices';
import type { JoinRequest, RoomPreview, SessionSnapshot } from '../types';
import { expectShape, HttpClient, isRecord, type HttpClientOptions } from './HttpClient';
import { HttpSession, type MediaConfig } from './HttpSession';

interface JoinResponse {
  sessionToken: string;
  session: SessionSnapshot;
  media: MediaConfig;
}

/** The token is only ever a path segment of the rooms paths, whatever characters it holds. */
const roomPath = (joinToken: string) => `/api/rooms/${encodeURIComponent(joinToken)}`;

/**
 * `RoomsService` over HTTP (`getRoomPreview`, `joinRoom` in `openapi.yaml` 0.7.0). The meeting
 * rules (name length, capacity, passwords) are checked by the server, not here.
 */
export class HttpRoomsService implements RoomsService {
  private readonly client: HttpClient;

  constructor(options: HttpClientOptions = {}) {
    this.client = new HttpClient(options);
  }

  async getPreview(joinToken: string): Promise<RoomPreview> {
    const { body } = await this.client.request('GET', roomPath(joinToken));
    return expectShape<RoomPreview>(
      body,
      (p) =>
        typeof p.roomId === 'string' &&
        typeof p.name === 'string' &&
        typeof p.participantCount === 'number' &&
        typeof p.maxParticipants === 'number' &&
        typeof p.passwordRequired === 'boolean',
    );
  }

  async join(joinToken: string, request: JoinRequest): Promise<MeetingSession> {
    const body: Record<string, unknown> = {
      displayName: request.displayName,
      micOn: request.micOn,
      camOn: request.camOn,
    };
    if (request.password !== undefined) body.password = request.password;
    const response = await this.client.request('POST', `${roomPath(joinToken)}/join`, { body });
    const joined = expectShape<JoinResponse>(
      response.body,
      (r) =>
        typeof r.sessionToken === 'string' &&
        r.sessionToken !== '' &&
        isRecord(r.media) &&
        isRecord(r.session) &&
        typeof r.session.selfId === 'string' &&
        Array.isArray(r.session.participants),
    );
    return new HttpSession(this.client, joined);
  }
}
