import { useEffect, useState } from 'react';
import { useServices } from '../../services';
import type { DeviceLists } from '../../services/media/MediaService';

export interface DeviceChoice {
  cameraId?: string;
  microphoneId?: string;
  speakerId?: string;
}

/**
 * Local camera and microphone, through the media service. Re-acquires the stream when the
 * camera, microphone or on/off choices change, and releases it on unmount.
 */
export function useLocalMedia(camOn: boolean, micOn: boolean, choice: DeviceChoice) {
  const { media } = useServices();
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [devices, setDevices] = useState<DeviceLists>({ cameras: [], microphones: [], speakers: [] });
  const [level, setLevel] = useState(0);

  useEffect(() => {
    let active = true;
    let acquired: MediaStream | null = null;
    void media
      .getStream({ video: camOn, audio: micOn, cameraId: choice.cameraId, microphoneId: choice.microphoneId })
      .then(async (s) => {
        if (!active) {
          media.stopStream(s);
          return;
        }
        acquired = s;
        setStream(s);
        // Labels are only readable after permission is granted, so list devices afterwards.
        const lists = await media.listDevices();
        if (active) setDevices(lists);
      });
    return () => {
      active = false;
      media.stopStream(acquired);
      setStream(null);
    };
  }, [media, camOn, micOn, choice.cameraId, choice.microphoneId]);

  useEffect(() => {
    if (!micOn) {
      setLevel(0);
      return;
    }
    return media.watchLevel(stream, setLevel);
  }, [media, stream, micOn]);

  const hasVideo = !!stream && stream.getVideoTracks().length > 0;
  return { stream, hasVideo, devices, level, canChooseSpeaker: media.canChooseSpeaker() };
}
