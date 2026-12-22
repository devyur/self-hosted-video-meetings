import type { DeviceLists, MediaService } from './MediaService';

export const MOCK_DEVICES: DeviceLists = {
  cameras: [
    { id: 'cam-1', label: 'Integrated Webcam' },
    { id: 'cam-2', label: 'USB Camera' },
  ],
  microphones: [
    { id: 'mic-1', label: 'Microphone Array (Realtek)' },
    { id: 'mic-2', label: 'Headset Microphone' },
  ],
  speakers: [
    { id: 'spk-1', label: 'Speakers (Realtek Audio)' },
    { id: 'spk-2', label: 'Headphones' },
  ],
};

/** Fake devices and no streams: the UI shows avatars in place of video. */
export function createMockMedia(level = 0.5): MediaService {
  return {
    listDevices: async () => MOCK_DEVICES,
    getStream: async () => null,
    stopStream: () => {},
    watchLevel: (_stream, onLevel) => {
      onLevel(level);
      return () => {};
    },
    canChooseSpeaker: () => true,
  };
}
