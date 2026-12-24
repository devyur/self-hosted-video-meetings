import type {
  BackupSettings,
  CreateRoomInput,
  HostFile,
  HostSettings,
  JoinRequest,
  RoomPreview,
  RoomSummary,
  ServerStatus,
  SessionEvent,
  SessionSnapshot,
  SharedFile,
  ChatMessage,
  StorageOverview,
} from './types';

/**
 * The single boundary between the UI and the host server.
 *
 * Every backend call the app makes goes through one of these interfaces. Components never
 * call `fetch` or open sockets themselves: they get an implementation from
 * `useServices()`. Swap the implementation (mock today, HTTP and WebSocket later) without
 * touching the UI.
 *
 * All methods reject with `ServiceError` only.
 */
export interface MeetingServices {
  rooms: RoomsService;
  host: HostService;
}

/** Guest-facing calls made before a participant is in a room. */
export interface RoomsService {
  /** Room details for the pre-join screen. Rejects `not_found` or `server_unavailable`. */
  getPreview(joinToken: string): Promise<RoomPreview>;
  /**
   * Joins the room. Rejects `not_found`, `room_full`, `wrong_password` or
   * `server_unavailable`. No media is sent before this resolves.
   */
  join(joinToken: string, request: JoinRequest): Promise<MeetingSession>;
}

/** A live membership in one room. Every call is authorized by this membership. */
export interface MeetingSession {
  /** State at the moment of joining. Later changes arrive as events. */
  readonly snapshot: SessionSnapshot;
  /** Subscribes to server-pushed events. Returns an unsubscribe function. */
  subscribe(listener: (event: SessionEvent) => void): () => void;
  sendChat(text: string): Promise<ChatMessage>;
  /**
   * Changes the display name in place. Everyone in the room, you included, gets
   * `participant-updated` (as for `setMedia`); no notice is shown for it. Rejects
   * `invalid_input` or `not_in_room`.
   */
  rename(displayName: string): Promise<void>;
  setMedia(state: { micOn: boolean; camOn: boolean }): Promise<void>;
  /** Rejects `file_too_large`, `room_storage_full` or `total_storage_full`. */
  uploadFile(file: File, onProgress?: (fraction: number) => void): Promise<SharedFile>;
  downloadFile(fileId: string): Promise<Blob>;
  /** All of the room's files as one ZIP archive. */
  downloadAllFiles(): Promise<Blob>;
  /**
   * How loud each other participant is right now, 0–1, by participant id, about six times a
   * second. The real implementation measures the incoming WebRTC audio; your own level comes
   * from your microphone. Returns a stop function.
   */
  watchAudioLevels(listener: (levels: Record<string, number>) => void): () => void;
  /** Tries to restore a dropped connection. */
  reconnect(): Promise<void>;
  /**
   * Frees the seat. Resolves when the room is already gone or you are no longer in it (the
   * server answers 204 for any session), and closes the session either way; leaving twice
   * is harmless. Rejects `server_unavailable` only when the server can't be reached.
   */
  leave(): Promise<void>;
}

/** Host dashboard calls. Only reachable from the host PC. */
export interface HostService {
  getStatus(): Promise<ServerStatus>;
  startServer(): Promise<ServerStatus>;
  stopServer(): Promise<ServerStatus>;
  restartServer(): Promise<ServerStatus>;

  listRooms(): Promise<RoomSummary[]>;
  createRoom(input: CreateRoomInput): Promise<RoomSummary>;
  deleteRoom(roomId: string): Promise<void>;

  listFiles(): Promise<HostFile[]>;
  deleteFile(fileId: string): Promise<void>;
  getStorage(): Promise<StorageOverview>;

  getSettings(): Promise<HostSettings>;
  updateSettings(settings: HostSettings): Promise<HostSettings>;

  getBackup(): Promise<BackupSettings>;
  setBackupEnabled(enabled: boolean): Promise<BackupSettings>;
  runBackup(): Promise<BackupSettings>;
}
