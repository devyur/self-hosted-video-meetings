/**
 * Domain types shared by the UI and every implementation of the services layer.
 * These describe what the host server sends and accepts; they hold no behaviour.
 */

export type RoomType = 'persistent' | 'temporary';

/** What a guest may see about a room before joining: a count, never names. */
export interface RoomPreview {
  roomId: string;
  name: string;
  type: RoomType;
  participantCount: number;
  maxParticipants: number;
  passwordRequired: boolean;
}

export interface Participant {
  id: string;
  displayName: string;
  micOn: boolean;
  camOn: boolean;
  isSelf: boolean;
}

export interface ChatMessage {
  id: string;
  participantId: string;
  senderName: string;
  text: string;
  /** ISO-8601 timestamp set by the server. */
  sentAt: string;
}

export interface SharedFile {
  id: string;
  roomId: string;
  name: string;
  sizeBytes: number;
  uploadedBy: string;
  /** ISO-8601 timestamp set by the server. */
  uploadedAt: string;
}

export type ConnectionState = 'connected' | 'reconnecting' | 'disconnected';
export type ConnectionQuality = 'good' | 'fair' | 'poor';

export interface ConnectionInfo {
  state: ConnectionState;
  quality: ConnectionQuality;
  latencyMs: number | null;
  packetLossPct: number | null;
}

export interface RoomStorage {
  usedBytes: number;
  limitBytes: number;
}

/** Everything a participant needs right after joining. */
export interface SessionSnapshot {
  roomId: string;
  roomName: string;
  roomType: RoomType;
  hasPassword: boolean;
  maxParticipants: number;
  joinUrl: string;
  selfId: string;
  participants: Participant[];
  activeSpeakerId: string | null;
  messages: ChatMessage[];
  files: SharedFile[];
  storage: RoomStorage;
  maxFileBytes: number;
  connection: ConnectionInfo;
}

/** Pushed by the server while a participant is in a room. */
export type SessionEvent =
  | { type: 'participant-joined'; participant: Participant }
  | { type: 'participant-left'; participantId: string }
  | { type: 'participant-updated'; participant: Participant }
  | { type: 'active-speaker'; participantId: string | null }
  | { type: 'chat-message'; message: ChatMessage }
  | { type: 'file-uploaded'; file: SharedFile; storage: RoomStorage }
  | { type: 'connection'; connection: ConnectionInfo };

export interface JoinRequest {
  displayName: string;
  password?: string;
  micOn: boolean;
  camOn: boolean;
}

/* ---------- Host dashboard ---------- */

export type ServerState = 'running' | 'stopped' | 'restarting';

export interface ServerStatus {
  state: ServerState;
  /** ISO-8601, null while stopped. */
  startedAt: string | null;
  autoRestart: boolean;
  crashesToday: number;
  /** Address guests use from outside the home network; null until a tunnel is set up. */
  publicAddress: string | null;
  dashboardUrl: string;
}

export interface RoomSummary {
  id: string;
  name: string;
  type: RoomType;
  participantCount: number;
  maxParticipants: number;
  hasPassword: boolean;
  joinUrl: string;
  /** Temporary rooms only: when an empty room will be removed (ISO-8601). */
  expiresAt: string | null;
}

export interface CreateRoomInput {
  name: string;
  type: RoomType;
  maxParticipants: number;
  password?: string;
}

export interface HostFile extends SharedFile {
  roomName: string;
}

export interface StorageOverview {
  usedBytes: number;
  totalLimitBytes: number;
  rooms: Array<{ roomId: string; roomName: string; usedBytes: number; limitBytes: number }>;
}

export interface HostSettings {
  maxFileBytes: number;
  roomStorageBytes: number;
  totalStorageBytes: number;
  defaultMaxParticipants: number;
}

export interface BackupSettings {
  enabled: boolean;
  folder: string;
  /** ISO-8601, null if it never ran. */
  lastRunAt: string | null;
}
