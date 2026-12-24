import { ServiceError } from '../errors';
import type { MeetingSession } from '../MeetingServices';
import type { ChatMessage, Participant, SessionEvent, SessionSnapshot, SharedFile } from '../types';
import { expectShape, type HttpClient } from './HttpClient';

/** `media` from the join response (`openapi.yaml` `MediaConfig`), for the media connection (#24). */
export interface MediaConfig {
  iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
  iceTransportPolicy: 'all' | 'relay';
  maxVideoBitrateKbps: number;
}

/** What only `src/services/http/` may read from a session: the bearer token and media setup. */
export interface SessionCredentials {
  sessionToken: string;
  media: MediaConfig;
}

let readCredentials: (session: HttpSession) => SessionCredentials;

/**
 * The token and media setup of a session, for code in `src/services/http/` only (#10's socket
 * client authenticates with the token). They aren't on `MeetingSession`, the services index
 * doesn't export this, and they are never stored, logged or put in a URL.
 */
export function sessionCredentials(session: HttpSession): SessionCredentials {
  return readCredentials(session);
}

const notConnected = (feature: string) =>
  new ServiceError('server_unavailable', `${feature} isn't connected to the server yet.`);

/**
 * A membership in one room on the real server (`/api/session`, `openapi.yaml` 0.7.0).
 *
 * Live events (#10): nothing pushes events yet, apart from the temporary local echo after a
 * `PATCH` (below). #10's socket client takes the token from `sessionCredentials`, opens the
 * socket after the join and hands each `SessionEvent` to `deliver`. Neither the UI nor the
 * `MeetingSession` interface changes for it.
 */
export class HttpSession implements MeetingSession {
  readonly snapshot: SessionSnapshot;
  // Private fields: not enumerable, not in JSON.stringify or console output of the object.
  #token: string;
  #media: MediaConfig;
  private readonly client: HttpClient;
  private readonly listeners = new Set<(event: SessionEvent) => void>();
  private closed = false;
  private leaving: Promise<void> | undefined;
  /** Your own entry as last known, for the local echo after a `PATCH`. */
  private self: Participant;

  static {
    readCredentials = (session) => ({ sessionToken: session.#token, media: session.#media });
  }

  constructor(client: HttpClient, response: { sessionToken: string; session: SessionSnapshot; media: MediaConfig }) {
    this.client = client;
    this.#token = response.sessionToken;
    this.#media = response.media;
    this.snapshot = response.session;
    const self = response.session.participants.find((p) => p.id === response.session.selfId);
    this.self = self ?? { id: response.session.selfId, displayName: '', micOn: false, camOn: false, isSelf: true };
  }

  subscribe(listener: (event: SessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * The one way events reach the listeners, for code in `src/services/http/` only (#10's
   * socket client). Dropped once the session is closed.
   */
  deliver(event: SessionEvent): void {
    if (this.closed) return;
    if (event.type === 'participant-updated' && event.participant.id === this.self.id) this.self = { ...event.participant };
    [...this.listeners].forEach((listener) => listener(event));
  }

  rename(displayName: string): Promise<void> {
    return this.updateSelf({ displayName });
  }

  setMedia(state: { micOn: boolean; camOn: boolean }): Promise<void> {
    return this.updateSelf({ micOn: state.micOn, camOn: state.camOn });
  }

  /**
   * `PATCH /api/session/me`. The server sends `participant-updated` to everyone, the sender
   * included, but only over the socket, which #9 doesn't open. Until #10 does, a 204 is echoed
   * locally as that event, so your own tile and buttons change. #10 removes the echo.
   */
  private async updateSelf(change: Partial<Pick<Participant, 'displayName' | 'micOn' | 'camOn'>>): Promise<void> {
    if (this.closed) throw new ServiceError('not_in_room');
    await this.client.request('PATCH', '/api/session/me', { token: this.#token, body: change });
    this.deliver({ type: 'participant-updated', participant: { ...this.self, ...change, isSelf: true } });
  }

  sendChat(_text: string): Promise<ChatMessage> {
    return Promise.reject(notConnected('Chat')); // #11
  }

  uploadFile(_file: File, _onProgress?: (fraction: number) => void): Promise<SharedFile> {
    return Promise.reject(notConnected('Sharing files')); // #12
  }

  downloadFile(_fileId: string): Promise<Blob> {
    return Promise.reject(notConnected('Downloading files')); // #13
  }

  downloadAllFiles(): Promise<Blob> {
    return Promise.reject(notConnected('Downloading files')); // #13
  }

  /** Measured from incoming WebRTC audio, which doesn't exist yet (#25, #27). */
  watchAudioLevels(_listener: (levels: Record<string, number>) => void): () => void {
    return () => {};
  }

  /**
   * For now only checks the session is still valid (`GET /api/session`); the snapshot and the
   * listeners are left alone. #10 replaces it with reopening the socket and catching up.
   */
  async reconnect(): Promise<void> {
    if (this.closed) throw new ServiceError('not_in_room');
    const { body } = await this.client.request('GET', '/api/session', { token: this.#token });
    expectShape<SessionSnapshot>(body, (s) => typeof s.selfId === 'string' && Array.isArray(s.participants));
  }

  /**
   * `DELETE /api/session`, with `keepalive` so it still arrives when called from the page's
   * `pagehide` handler, and no body. The server answers 204 for any token. Once that arrives
   * the session is closed: listeners are cleared and later calls send nothing.
   */
  leave(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.leaving ??= this.client.request('DELETE', '/api/session', { token: this.#token, keepalive: true }).then(
      () => {
        this.closed = true;
        this.listeners.clear();
      },
      (error: unknown) => {
        this.leaving = undefined;
        throw error;
      },
    );
    return this.leaving;
  }
}
