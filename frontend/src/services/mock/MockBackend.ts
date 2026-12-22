import { ServiceError } from '../errors';
import type { HostService, MeetingServices, MeetingSession, RoomsService } from '../MeetingServices';
import type {
  BackupSettings,
  ChatMessage,
  ConnectionInfo,
  CreateRoomInput,
  HostFile,
  HostSettings,
  JoinRequest,
  Participant,
  RoomPreview,
  RoomSummary,
  RoomType,
  ServerStatus,
  SessionEvent,
  SessionSnapshot,
  SharedFile,
  StorageOverview,
} from '../types';
import { SEED_ROOMS, SEED_SETTINGS, SIMULATED_LINES, seedBackup } from './seed';
import { buildZip } from './zip';

export const TEMPORARY_ROOM_GRACE_MS = 10 * 60_000;
const MINUTE = 60_000;

export interface MockBackendOptions {
  /** Delay added to every call, to feel like a network. Default 0. */
  latencyMs?: number;
  /** Clock, injectable for tests. Default `Date.now`. */
  now?: () => number;
  /** Load the sample rooms, people and files. Default true. */
  seed?: boolean;
  /** Remote participants take turns speaking and post chat now and then. Default false. */
  simulateActivity?: boolean;
  /** Origin used to build join links. Default the page's origin. */
  origin?: string;
}

interface ParticipantRecord {
  id: string;
  displayName: string;
  micOn: boolean;
  camOn: boolean;
}

interface RoomRecord {
  id: string;
  token: string;
  name: string;
  type: RoomType;
  maxParticipants: number;
  password: string | null;
  participants: Map<string, ParticipantRecord>;
  messages: ChatMessage[];
  activeSpeakerId: string | null;
  emptySince: number | null;
  sessions: Set<MockSession>;
}

interface FileRecord {
  meta: SharedFile;
  roomName: string;
  content: Blob;
}

const GOOD_CONNECTION: ConnectionInfo = { state: 'connected', quality: 'good', latencyMs: 38, packetLossPct: 0 };

/**
 * In-memory stand-in for the host server. It enforces the same rules the real server must
 * (passwords, room limits, quotas, temporary-room cleanup) so the UI can be built and
 * tested against realistic behaviour.
 */
export class MockBackend {
  readonly services: MeetingServices;

  private readonly latencyMs: number;
  readonly now: () => number;
  private readonly origin: string;
  private counter = 0;
  private timers: ReturnType<typeof setInterval>[] = [];

  private server: { state: ServerStatus['state']; startedAt: number | null; crashesToday: number };
  private rooms = new Map<string, RoomRecord>();
  private files = new Map<string, FileRecord>();
  private settings: HostSettings = { ...SEED_SETTINGS };
  private backup: BackupSettings;

  constructor(options: MockBackendOptions = {}) {
    this.latencyMs = options.latencyMs ?? 0;
    this.now = options.now ?? Date.now;
    this.origin = options.origin ?? (typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    this.server = { state: 'running', startedAt: this.now() - 72 * MINUTE, crashesToday: 0 };
    this.backup = seedBackup(this.now());
    if (options.seed ?? true) this.loadSeed();
    if (options.simulateActivity) this.startSimulation();

    this.services = { rooms: this.createRoomsService(), host: this.createHostService() };
  }

  /** Stops simulation timers. */
  dispose() {
    this.timers.forEach(clearInterval);
    this.timers = [];
  }

  /* ---------- test and demo controls (not part of the services contract) ---------- */

  /** Pushes a connection change to every session in a room. */
  simulateConnection(roomId: string, connection: ConnectionInfo) {
    const room = this.rooms.get(roomId);
    room?.sessions.forEach((s) => s.setConnection(connection));
  }

  /** A remote participant joins, as if from another browser. */
  simulateJoin(roomId: string, displayName: string): string {
    const room = this.requireRoom(roomId);
    const record: ParticipantRecord = { id: this.id('p'), displayName, micOn: true, camOn: true };
    room.participants.set(record.id, record);
    room.emptySince = null;
    this.broadcast(room, (selfId) => ({ type: 'participant-joined', participant: toParticipant(record, selfId) }));
    return record.id;
  }

  /** A remote participant posts a chat message. */
  simulateChat(roomId: string, participantId: string, text: string) {
    const room = this.requireRoom(roomId);
    const sender = room.participants.get(participantId);
    if (!sender) throw new Error(`No participant ${participantId}`);
    this.addMessage(room, sender, text);
  }

  roomIdForToken(token: string): string | undefined {
    return [...this.rooms.values()].find((r) => r.token === token)?.id;
  }

  /* ---------- guest services ---------- */

  private createRoomsService(): RoomsService {
    return {
      getPreview: (token) =>
        this.call(() => {
          this.requireServer();
          return toPreview(this.requireRoomByToken(token));
        }),
      join: (token, request) => this.call(() => this.join(token, request)),
    };
  }

  private join(token: string, request: JoinRequest): MeetingSession {
    this.requireServer();
    const room = this.requireRoomByToken(token);
    const displayName = request.displayName.trim();
    if (!displayName) throw new ServiceError('invalid_input', 'Enter a name so others know who you are.');
    if (displayName.length > 60) throw new ServiceError('invalid_input', 'Names can be up to 60 characters.');
    if (room.password !== null && request.password !== room.password) throw new ServiceError('wrong_password');
    if (room.participants.size >= room.maxParticipants) {
      throw new ServiceError('room_full', `${room.name} allows ${room.maxParticipants} people and all of them are in the call.`);
    }

    const record: ParticipantRecord = { id: this.id('p'), displayName, micOn: request.micOn, camOn: request.camOn };
    this.broadcast(room, (selfId) => ({ type: 'participant-joined', participant: toParticipant(record, selfId) }));
    room.participants.set(record.id, record);
    room.emptySince = null;

    const snapshot: SessionSnapshot = {
      roomId: room.id,
      roomName: room.name,
      roomType: room.type,
      hasPassword: room.password !== null,
      maxParticipants: room.maxParticipants,
      joinUrl: this.joinUrl(room),
      selfId: record.id,
      participants: [...room.participants.values()].map((p) => toParticipant(p, record.id)),
      activeSpeakerId: room.activeSpeakerId,
      messages: [...room.messages],
      files: this.roomFiles(room.id).map((f) => ({ ...f.meta })),
      storage: this.roomStorage(room.id),
      maxFileBytes: this.settings.maxFileBytes,
      connection: { ...GOOD_CONNECTION },
    };
    const session = new MockSession(this, room.id, record.id, snapshot);
    room.sessions.add(session);
    return session;
  }

  /* ---------- session operations, called by MockSession ---------- */

  /** @internal */
  sessionCall<T>(session: MockSession, fn: (room: RoomRecord, self: ParticipantRecord) => T | Promise<T>): Promise<T> {
    return this.call(() => {
      this.requireServer();
      const room = this.rooms.get(session.roomId);
      const self = room?.participants.get(session.selfId);
      if (!room || !self || session.closed) throw new ServiceError('not_in_room');
      return fn(room, self);
    });
  }

  /** @internal */
  addMessage(room: RoomRecord, sender: ParticipantRecord, rawText: string): ChatMessage {
    const text = rawText.trim();
    if (!text) throw new ServiceError('invalid_input', 'Messages cannot be empty.');
    if (text.length > 2000) throw new ServiceError('invalid_input', 'Messages can be up to 2000 characters.');
    const message: ChatMessage = {
      id: this.id('m'),
      participantId: sender.id,
      senderName: sender.displayName,
      text,
      sentAt: new Date(this.now()).toISOString(),
    };
    room.messages.push(message);
    this.broadcast(room, () => ({ type: 'chat-message', message }));
    return message;
  }

  /** @internal */
  updateParticipant(room: RoomRecord, record: ParticipantRecord) {
    this.broadcast(room, (selfId) => ({ type: 'participant-updated', participant: toParticipant(record, selfId) }));
  }

  /** @internal */
  async storeUpload(room: RoomRecord, self: ParticipantRecord, file: File): Promise<SharedFile> {
    const name = sanitizeFileName(file.name);
    if (file.size > this.settings.maxFileBytes) throw new ServiceError('file_too_large');
    if (this.roomStorage(room.id).usedBytes + file.size > this.settings.roomStorageBytes) {
      throw new ServiceError('room_storage_full');
    }
    if (this.totalUsed() + file.size > this.settings.totalStorageBytes) throw new ServiceError('total_storage_full');

    const meta: SharedFile = {
      id: this.id('f'),
      roomId: room.id,
      name,
      sizeBytes: file.size,
      uploadedBy: self.displayName,
      uploadedAt: new Date(this.now()).toISOString(),
    };
    this.files.set(meta.id, { meta, roomName: room.name, content: file });
    const storage = this.roomStorage(room.id);
    this.broadcast(room, () => ({ type: 'file-uploaded', file: { ...meta }, storage }));
    return { ...meta };
  }

  /**
   * @internal Fake audio levels for everyone but the listener: the active speaker is loud
   * and varies, others with a mic on pick up a little room noise, muted people are silent.
   */
  audioLevels(roomId: string, listenerId: string): Record<string, number> {
    const room = this.rooms.get(roomId);
    const levels: Record<string, number> = {};
    if (!room) return levels;
    for (const p of room.participants.values()) {
      if (p.id === listenerId) continue;
      if (!p.micOn) levels[p.id] = 0;
      else if (p.id === room.activeSpeakerId) levels[p.id] = 0.35 + Math.random() * 0.6;
      else levels[p.id] = Math.random() * 0.08;
    }
    return levels;
  }

  /** @internal */
  fileContent(roomId: string, fileId: string): Blob {
    const record = this.files.get(fileId);
    if (!record || record.meta.roomId !== roomId) throw new ServiceError('not_found', 'This file is no longer available.');
    return record.content;
  }

  /** @internal */
  async zipRoom(roomId: string): Promise<Blob> {
    const entries = await Promise.all(
      this.roomFiles(roomId).map(async (f) => ({ name: f.meta.name, data: new Uint8Array(await blobBytes(f.content)) })),
    );
    return new Blob([buildZip(entries, new Date(this.now()))], { type: 'application/zip' });
  }

  /** @internal */
  removeParticipant(room: RoomRecord, session: MockSession) {
    room.sessions.delete(session);
    room.participants.delete(session.selfId);
    if (room.activeSpeakerId === session.selfId) room.activeSpeakerId = null;
    if (room.participants.size === 0) room.emptySince = this.now();
    this.broadcast(room, () => ({ type: 'participant-left', participantId: session.selfId }));
  }

  /** @internal */
  isRunning() {
    return this.server.state === 'running';
  }

  /* ---------- host services ---------- */

  private createHostService(): HostService {
    return {
      getStatus: () => this.call(() => this.status()),
      startServer: () => this.call(() => this.setServer('running')),
      stopServer: () => this.call(() => this.setServer('stopped')),
      restartServer: () => this.call(() => this.setServer('running')),

      listRooms: () => this.call(() => [...this.rooms.values()].map((r) => this.summary(r))),
      createRoom: (input) => this.call(() => this.createRoom(input)),
      deleteRoom: (roomId) =>
        this.call(() => {
          const room = this.requireRoom(roomId);
          room.sessions.forEach((s) => s.setConnection({ ...GOOD_CONNECTION, state: 'disconnected' }));
          this.rooms.delete(roomId);
        }),

      listFiles: () =>
        this.call(() =>
          [...this.files.values()]
            .map((f): HostFile => ({ ...f.meta, roomName: f.roomName }))
            .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt)),
        ),
      deleteFile: (fileId) =>
        this.call(() => {
          if (!this.files.delete(fileId)) throw new ServiceError('not_found', 'This file was already deleted.');
        }),
      getStorage: () => this.call(() => this.storageOverview()),

      getSettings: () => this.call(() => ({ ...this.settings })),
      updateSettings: (settings) =>
        this.call(() => {
          const values = Object.values(settings);
          if (values.some((v) => !Number.isFinite(v) || v <= 0)) {
            throw new ServiceError('invalid_input', 'Limits must be positive numbers.');
          }
          if (settings.roomStorageBytes > settings.totalStorageBytes) {
            throw new ServiceError('invalid_input', 'Storage per room cannot be more than total storage.');
          }
          this.settings = { ...settings };
          return { ...this.settings };
        }),

      getBackup: () => this.call(() => ({ ...this.backup })),
      setBackupEnabled: (enabled) =>
        this.call(() => {
          this.backup = { ...this.backup, enabled };
          return { ...this.backup };
        }),
      runBackup: () =>
        this.call(() => {
          this.backup = { ...this.backup, lastRunAt: new Date(this.now()).toISOString() };
          return { ...this.backup };
        }),
    };
  }

  private createRoom(input: CreateRoomInput): RoomSummary {
    const name = input.name.trim();
    if (!name) throw new ServiceError('invalid_input', 'Give the room a name.');
    if (!Number.isInteger(input.maxParticipants) || input.maxParticipants < 2 || input.maxParticipants > 16) {
      throw new ServiceError('invalid_input', 'Max people must be a whole number from 2 to 16.');
    }
    const room: RoomRecord = {
      id: this.id('room'),
      token: randomToken(),
      name,
      type: input.type,
      maxParticipants: input.maxParticipants,
      password: input.password ? input.password : null,
      participants: new Map(),
      messages: [],
      activeSpeakerId: null,
      emptySince: this.now(),
      sessions: new Set(),
    };
    this.rooms.set(room.id, room);
    return this.summary(room);
  }

  private setServer(state: 'running' | 'stopped'): ServerStatus {
    this.server = {
      ...this.server,
      state,
      startedAt: state === 'running' ? this.now() : null,
    };
    const connection: ConnectionInfo =
      state === 'running' ? { ...GOOD_CONNECTION } : { state: 'disconnected', quality: 'poor', latencyMs: null, packetLossPct: null };
    this.rooms.forEach((room) => room.sessions.forEach((s) => s.setConnection(connection)));
    return this.status();
  }

  private status(): ServerStatus {
    return {
      state: this.server.state,
      startedAt: this.server.startedAt === null ? null : new Date(this.server.startedAt).toISOString(),
      autoRestart: true,
      crashesToday: this.server.crashesToday,
      publicAddress: null,
      dashboardUrl: `${this.origin}/dashboard`,
    };
  }

  /* ---------- helpers ---------- */

  private async call<T>(fn: () => T | Promise<T>): Promise<T> {
    if (this.latencyMs > 0) await new Promise((r) => setTimeout(r, this.latencyMs));
    this.sweepTemporaryRooms();
    return fn();
  }

  /** Removes temporary rooms that have been empty for longer than the grace period. */
  private sweepTemporaryRooms() {
    for (const room of this.rooms.values()) {
      if (room.type === 'temporary' && room.emptySince !== null && this.now() - room.emptySince >= TEMPORARY_ROOM_GRACE_MS) {
        this.rooms.delete(room.id);
      }
    }
  }

  private broadcast(room: RoomRecord, make: (selfId: string) => SessionEvent) {
    room.sessions.forEach((s) => s.emit(make(s.selfId)));
  }

  private requireServer() {
    if (this.server.state !== 'running') throw new ServiceError('server_unavailable');
  }

  private requireRoom(roomId: string): RoomRecord {
    const room = this.rooms.get(roomId);
    if (!room) throw new ServiceError('not_found');
    return room;
  }

  private requireRoomByToken(token: string): RoomRecord {
    const room = [...this.rooms.values()].find((r) => r.token === token);
    if (!room) throw new ServiceError('not_found');
    return room;
  }

  private roomFiles(roomId: string): FileRecord[] {
    return [...this.files.values()]
      .filter((f) => f.meta.roomId === roomId)
      .sort((a, b) => b.meta.uploadedAt.localeCompare(a.meta.uploadedAt));
  }

  private roomStorage(roomId: string) {
    const usedBytes = this.roomFiles(roomId).reduce((sum, f) => sum + f.meta.sizeBytes, 0);
    return { usedBytes, limitBytes: this.settings.roomStorageBytes };
  }

  private totalUsed() {
    return [...this.files.values()].reduce((sum, f) => sum + f.meta.sizeBytes, 0);
  }

  private storageOverview(): StorageOverview {
    const byRoom = new Map<string, { roomId: string; roomName: string; usedBytes: number; limitBytes: number }>();
    for (const f of this.files.values()) {
      const entry = byRoom.get(f.meta.roomId) ?? {
        roomId: f.meta.roomId,
        roomName: this.rooms.get(f.meta.roomId)?.name ?? f.roomName,
        usedBytes: 0,
        limitBytes: this.settings.roomStorageBytes,
      };
      entry.usedBytes += f.meta.sizeBytes;
      byRoom.set(f.meta.roomId, entry);
    }
    return {
      usedBytes: this.totalUsed(),
      totalLimitBytes: this.settings.totalStorageBytes,
      rooms: [...byRoom.values()].sort((a, b) => b.usedBytes - a.usedBytes),
    };
  }

  private summary(room: RoomRecord): RoomSummary {
    const expires =
      room.type === 'temporary' && room.emptySince !== null ? new Date(room.emptySince + TEMPORARY_ROOM_GRACE_MS).toISOString() : null;
    return {
      id: room.id,
      name: room.name,
      type: room.type,
      participantCount: room.participants.size,
      maxParticipants: room.maxParticipants,
      hasPassword: room.password !== null,
      joinUrl: this.joinUrl(room),
      expiresAt: expires,
    };
  }

  private joinUrl(room: RoomRecord) {
    return `${this.origin}/r/${room.token}`;
  }

  private id(prefix: string) {
    this.counter += 1;
    return `${prefix}_${this.counter}`;
  }

  private loadSeed() {
    const now = this.now();
    for (const seed of SEED_ROOMS) {
      const room: RoomRecord = {
        id: seed.id,
        token: seed.token,
        name: seed.name,
        type: seed.type,
        maxParticipants: seed.maxParticipants,
        password: seed.password,
        participants: new Map(seed.participants.map((p) => [p.id, { ...p }])),
        messages: seed.messages.map((m) => ({
          id: this.id('m'),
          participantId: m.participantId,
          senderName: m.senderName,
          text: m.text,
          sentAt: new Date(now - m.minutesAgo * MINUTE).toISOString(),
        })),
        activeSpeakerId: seed.activeSpeakerId,
        emptySince:
          seed.participants.length === 0 ? now - (seed.emptyForMinutes ?? 0) * MINUTE : null,
        sessions: new Set(),
      };
      this.rooms.set(room.id, room);
      for (const f of seed.files) {
        const meta: SharedFile = {
          id: this.id('f'),
          roomId: room.id,
          name: f.name,
          sizeBytes: Math.round(f.sizeBytes),
          uploadedBy: f.uploadedBy,
          uploadedAt: new Date(now - f.minutesAgo * MINUTE).toISOString(),
        };
        // Sample files hold a short text body; their listed size is what the UI shows.
        const content = new Blob([`Sample file "${f.name}" from the mock backend.\n`], { type: 'text/plain' });
        this.files.set(meta.id, { meta, roomName: room.name, content });
      }
    }
  }

  private startSimulation() {
    let tick = 0;
    this.timers.push(
      setInterval(() => {
        tick += 1;
        for (const room of this.rooms.values()) {
          if (room.sessions.size === 0) continue;
          const real = new Set([...room.sessions].map((s) => s.selfId));
          const remote = [...room.participants.values()].filter((p) => !real.has(p.id));
          const speakers = remote.filter((p) => p.micOn);
          if (speakers.length > 0) {
            room.activeSpeakerId = speakers[tick % speakers.length].id;
            this.broadcast(room, () => ({ type: 'active-speaker', participantId: room.activeSpeakerId }));
          }
          if (tick % 6 === 0 && remote.length > 0) {
            const sender = remote[tick % remote.length];
            this.addMessage(room, sender, SIMULATED_LINES[(tick / 6) % SIMULATED_LINES.length]);
          }
        }
      }, 3000),
    );
  }
}

/** One participant's membership in a room, as handed to the UI. */
export class MockSession implements MeetingSession {
  readonly snapshot: SessionSnapshot;
  closed = false;
  private listeners = new Set<(event: SessionEvent) => void>();
  private connection: ConnectionInfo;
  private readonly backend: MockBackend;
  readonly roomId: string;
  readonly selfId: string;

  constructor(backend: MockBackend, roomId: string, selfId: string, snapshot: SessionSnapshot) {
    this.backend = backend;
    this.roomId = roomId;
    this.selfId = selfId;
    this.snapshot = snapshot;
    this.connection = snapshot.connection;
  }

  subscribe(listener: (event: SessionEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** @internal */
  emit(event: SessionEvent) {
    if (this.closed) return;
    this.listeners.forEach((l) => l(event));
  }

  /** @internal */
  setConnection(connection: ConnectionInfo) {
    this.connection = connection;
    this.emit({ type: 'connection', connection });
  }

  sendChat(text: string) {
    return this.backend.sessionCall(this, (room, self) => this.backend.addMessage(room, self, text));
  }

  rename(displayName: string) {
    return this.backend.sessionCall(this, (room, self) => {
      const name = displayName.trim();
      if (!name) throw new ServiceError('invalid_input', 'Enter a name so others know who you are.');
      if (name.length > 60) throw new ServiceError('invalid_input', 'Names can be up to 60 characters.');
      self.displayName = name;
      this.backend.updateParticipant(room, self);
    });
  }

  setMedia(state: { micOn: boolean; camOn: boolean }) {
    return this.backend.sessionCall(this, (room, self) => {
      self.micOn = state.micOn;
      self.camOn = state.camOn;
      this.backend.updateParticipant(room, self);
    });
  }

  async uploadFile(file: File, onProgress?: (fraction: number) => void) {
    onProgress?.(0);
    const stored = await this.backend.sessionCall(this, (room, self) => this.backend.storeUpload(room, self, file));
    onProgress?.(1);
    return stored;
  }

  downloadFile(fileId: string) {
    return this.backend.sessionCall(this, () => this.backend.fileContent(this.roomId, fileId));
  }

  downloadAllFiles() {
    return this.backend.sessionCall(this, () => this.backend.zipRoom(this.roomId));
  }

  watchAudioLevels(listener: (levels: Record<string, number>) => void) {
    const tick = () => {
      if (!this.closed && this.connection.state === 'connected') listener(this.backend.audioLevels(this.roomId, this.selfId));
    };
    tick();
    const timer = setInterval(tick, 160);
    return () => clearInterval(timer);
  }

  async reconnect() {
    await Promise.resolve();
    if (!this.backend.isRunning()) throw new ServiceError('server_unavailable');
    if (this.connection.state !== 'connected') this.setConnection({ ...GOOD_CONNECTION });
  }

  async leave() {
    if (this.closed) return;
    await this.backend.sessionCall(this, (room) => {
      this.closed = true;
      this.listeners.clear();
      this.backend.removeParticipant(room, this);
    });
  }
}

function toParticipant(record: ParticipantRecord, selfId: string): Participant {
  return { ...record, isSelf: record.id === selfId };
}

function toPreview(room: RoomRecord): RoomPreview {
  return {
    roomId: room.id,
    name: room.name,
    type: room.type,
    participantCount: room.participants.size,
    maxParticipants: room.maxParticipants,
    passwordRequired: room.password !== null,
  };
}

/** Keeps only the base name and strips characters that are unsafe in file paths. */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim();
  return cleaned.slice(0, 200) || 'file';
}

function randomToken(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
}

function blobBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Response(blob).arrayBuffer();
}
