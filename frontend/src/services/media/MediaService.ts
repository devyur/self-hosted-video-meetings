export interface MediaDeviceOption {
  id: string;
  label: string;
}

export interface DeviceLists {
  cameras: MediaDeviceOption[];
  microphones: MediaDeviceOption[];
  speakers: MediaDeviceOption[];
}

export interface PreviewRequest {
  video: boolean;
  audio: boolean;
  cameraId?: string;
  microphoneId?: string;
}

/**
 * Local camera, microphone and speaker access. This is the browser, not the backend, but it
 * sits behind an interface for the same reason: tests and machines without devices use the
 * mock, and the UI never touches `navigator.mediaDevices` directly.
 */
export interface MediaService {
  listDevices(): Promise<DeviceLists>;
  /** Resolves null when the user blocks access or there is no device. */
  getStream(request: PreviewRequest): Promise<MediaStream | null>;
  stopStream(stream: MediaStream | null): void;
  /** Calls back with microphone level 0–1 about ten times a second. Returns a stop function. */
  watchLevel(stream: MediaStream | null, onLevel: (level: number) => void): () => void;
  /** Whether the browser lets a page choose the audio output device. */
  canChooseSpeaker(): boolean;
}
