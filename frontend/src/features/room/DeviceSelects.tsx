import type { ReactNode } from 'react';
import type { DeviceLists } from '../../services/media/MediaService';
import type { DeviceChoice } from './useLocalMedia';

interface DeviceSelectsProps {
  devices: DeviceLists;
  choice: DeviceChoice;
  onChange: (choice: DeviceChoice) => void;
  canChooseSpeaker: boolean;
  /** Rendered beside the speaker select, e.g. a test-sound button. */
  speakerExtra?: ReactNode;
}

export function DeviceSelects({ devices, choice, onChange, canChooseSpeaker, speakerExtra }: DeviceSelectsProps) {
  return (
    <>
      <label className="field">
        Camera
        <select
          value={choice.cameraId ?? devices.cameras[0]?.id ?? ''}
          onChange={(e) => onChange({ ...choice, cameraId: e.target.value })}
          disabled={devices.cameras.length === 0}
        >
          {devices.cameras.length === 0 && <option value="">No camera found</option>}
          {devices.cameras.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Microphone
        <select
          value={choice.microphoneId ?? devices.microphones[0]?.id ?? ''}
          onChange={(e) => onChange({ ...choice, microphoneId: e.target.value })}
          disabled={devices.microphones.length === 0}
        >
          {devices.microphones.length === 0 && <option value="">No microphone found</option>}
          {devices.microphones.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </label>
      <div className="row-end">
        <label className="field">
          Speaker
          <select
            value={choice.speakerId ?? devices.speakers[0]?.id ?? ''}
            onChange={(e) => onChange({ ...choice, speakerId: e.target.value })}
            disabled={!canChooseSpeaker || devices.speakers.length === 0}
          >
            {(!canChooseSpeaker || devices.speakers.length === 0) && <option value="">System default</option>}
            {canChooseSpeaker &&
              devices.speakers.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
          </select>
        </label>
        {speakerExtra}
      </div>
      {!canChooseSpeaker && (
        <span className="muted small">This browser plays sound through the system output.</span>
      )}
    </>
  );
}
