import { useState, type FormEvent, type ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { Avatar, LocalVideo, MicMeter, VideoPlaceholder } from '../../components/Video';
import { loadDisplayName } from '../../lib/displayName';
import { playTestSound } from '../../lib/testSound';
import type { JoinRequest, RoomPreview } from '../../services';
import { DeviceSelects } from './DeviceSelects';
import { useLocalMedia, type DeviceChoice } from './useLocalMedia';

export interface PreJoinResult {
  request: JoinRequest;
  devices: DeviceChoice;
}

interface PreJoinProps {
  preview: RoomPreview;
  busy: boolean;
  /** Error from the last join attempt, shown under the password or name. */
  error: { field: 'password' | 'name' | 'form'; message: string } | null;
  onJoin: (result: PreJoinResult) => void;
  /** "Back to dashboard" for the host; absent for guests. */
  backLink?: ReactNode;
}

/** Camera preview, device choice and name. Nothing is sent to anyone until Join. */
export function PreJoin({ preview, busy, error, onJoin, backLink }: PreJoinProps) {
  const [name, setName] = useState(loadDisplayName);
  const [password, setPassword] = useState('');
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [choice, setChoice] = useState<DeviceChoice>({});
  const [nameMissing, setNameMissing] = useState(false);
  const media = useLocalMedia(camOn, micOn, choice);

  const others = preview.participantCount;
  const countText =
    others === 0 ? 'Nobody is in the meeting yet' : `${others} ${others === 1 ? 'person is' : 'people are'} in the meeting`;
  const mediaText =
    micOn && camOn ? 'camera and microphone' : micOn ? 'microphone only' : camOn ? 'camera only, muted' : 'camera and microphone off';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setNameMissing(true);
      return;
    }
    onJoin({
      request: { displayName: name.trim(), password: preview.passwordRequired ? password : undefined, micOn, camOn },
      devices: choice,
    });
  };

  const nameError = nameMissing && !name.trim() ? 'Enter a name so others know who you are.' : error?.field === 'name' ? error.message : null;
  const passwordError = error?.field === 'password' ? error.message : null;

  return (
    <main className="prejoin">
      <section className="prejoin-preview" aria-label="Camera preview">
        <div className="preview-frame">
          {camOn && media.hasVideo && media.stream ? (
            <LocalVideo stream={media.stream} />
          ) : camOn ? (
            <VideoPlaceholder />
          ) : (
            <div className="avatar-wrap">
              <Avatar name={name || '?'} size={112} />
              <span>Camera is off. You can turn it on later.</span>
            </div>
          )}
          <span className="tag">Preview · only you can see this</span>
          <div className="preview-toggles">
            <button
              type="button"
              className="round-toggle"
              aria-label="Use microphone"
              aria-pressed={micOn}
              onClick={() => setMicOn((v) => !v)}
            >
              <Icon name={micOn ? 'mic' : 'micOff'} />
            </button>
            <button
              type="button"
              className="round-toggle"
              aria-label="Use camera"
              aria-pressed={camOn}
              onClick={() => setCamOn((v) => !v)}
            >
              <Icon name={camOn ? 'video' : 'videoOff'} />
            </button>
          </div>
        </div>
        <div className="card mic-test">
          <Icon name="mic" className="muted" />
          <span style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>Microphone test</span>
          <MicMeter level={media.level} />
          <span className="muted small" style={{ whiteSpace: 'nowrap' }}>
            {micOn ? (media.level > 0.05 ? 'Picking up sound' : 'Say something') : 'Microphone off'}
          </span>
        </div>
      </section>

      <form className="card prejoin-form" onSubmit={submit} noValidate>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span className="eyebrow">You're joining</span>
          <h1>{preview.name}</h1>
          <span className="muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Icon name="users" size={16} />
            {countText} · room holds {preview.maxParticipants}
          </span>
        </div>

        <div className="field">
          <label htmlFor="prejoin-name">Your name</label>
          <input
            id="prejoin-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
            autoComplete="nickname"
            aria-invalid={nameError ? true : undefined}
            aria-describedby="name-hint"
          />
          <span id="name-hint" className={nameError ? 'error-text' : 'hint'}>
            {nameError ?? 'Remembered in this browser. You can change it during the call.'}
          </span>
        </div>

        {preview.passwordRequired && (
          <div className="field">
            <label htmlFor="prejoin-password">Room password</label>
            <input
              id="prejoin-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              aria-invalid={passwordError ? true : undefined}
              aria-describedby={passwordError ? 'password-error' : undefined}
            />
            {passwordError && (
              <span id="password-error" className="error-text">
                {passwordError}
              </span>
            )}
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <DeviceSelects
            devices={media.devices}
            choice={choice}
            onChange={setChoice}
            canChooseSpeaker={media.canChooseSpeaker}
            speakerExtra={
              <button type="button" className="btn" onClick={playTestSound}>
                Test sound
              </button>
            }
          />
        </div>

        {error?.field === 'form' && <span className="error-text">{error.message}</span>}

        <button type="submit" className="btn btn-primary btn-join" disabled={busy}>
          {busy ? 'Joining…' : 'Join meeting'}
        </button>
        <span className="muted small" style={{ textAlign: 'center' }}>
          Joining with {mediaText}. Nothing is sent until you press Join.
        </span>
        {backLink}
      </form>
    </main>
  );
}
