import type { DeviceLists, MediaService, PreviewRequest } from './MediaService';

/** Real devices through `navigator.mediaDevices`. Needs HTTPS, or localhost. */
export function createBrowserMedia(): MediaService {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;

  return {
    async listDevices(): Promise<DeviceLists> {
      if (!md?.enumerateDevices) return { cameras: [], microphones: [], speakers: [] };
      const devices = await md.enumerateDevices();
      const pick = (kind: MediaDeviceKind, fallback: string) =>
        devices
          .filter((d) => d.kind === kind && d.deviceId)
          .map((d, i) => ({ id: d.deviceId, label: d.label || `${fallback} ${i + 1}` }));
      return {
        cameras: pick('videoinput', 'Camera'),
        microphones: pick('audioinput', 'Microphone'),
        speakers: pick('audiooutput', 'Speaker'),
      };
    },

    async getStream(request: PreviewRequest) {
      if (!md?.getUserMedia || (!request.video && !request.audio)) return null;
      try {
        return await md.getUserMedia({
          video: request.video ? (request.cameraId ? { deviceId: { exact: request.cameraId } } : true) : false,
          audio: request.audio ? (request.microphoneId ? { deviceId: { exact: request.microphoneId } } : true) : false,
        });
      } catch {
        return null;
      }
    },

    stopStream(stream) {
      stream?.getTracks().forEach((t) => t.stop());
    },

    watchLevel(stream, onLevel) {
      if (!stream || stream.getAudioTracks().length === 0 || typeof AudioContext === 'undefined') {
        onLevel(0);
        return () => {};
      }
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      const timer = setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
        onLevel(Math.min(1, peak / 64));
      }, 100);
      return () => {
        clearInterval(timer);
        void ctx.close();
      };
    },

    canChooseSpeaker() {
      return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
    },
  };
}
