import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { Avatar, LevelBars, LocalVideo, VideoPlaceholder } from '../../components/Video';
import type { Participant } from '../../services';

export const DEFAULT_VOLUME = 100;
export const MAX_VOLUME = 200;

interface ParticipantTileProps {
  participant: Participant;
  speaking: boolean;
  small: boolean;
  /** Self only: the local camera stream, if any. */
  stream: MediaStream | null;
  /** How loud this person is right now, 0–1. */
  level: number;
  /** Your playback volume for this person, 0–200 %. */
  volume: number;
  mutedForMe: boolean;
  hiddenForMe: boolean;
  focused: boolean;
  onVolume: (percent: number) => void;
  onToggleMute: () => void;
  onToggleHide: () => void;
  onToggleFocus: () => void;
}

export function ParticipantTile(props: ParticipantTileProps) {
  const { participant: p, speaking, small, stream, level, volume, mutedForMe, hiddenForMe, focused } = props;
  const label = p.isSelf ? `${p.displayName} (you)` : p.displayName;
  const [volumeOpen, setVolumeOpen] = useState(false);

  let body;
  if (hiddenForMe) {
    body = (
      <div className="avatar-wrap">
        <Icon name="eyeOff" />
        Video hidden for you
      </div>
    );
  } else if (!p.camOn) {
    body = (
      <div className="avatar-wrap">
        <Avatar name={p.displayName} size={small ? 52 : 96} />
        {!small && <span>Camera off</span>}
      </div>
    );
  } else if (p.isSelf && stream && stream.getVideoTracks().length > 0) {
    body = <LocalVideo stream={stream} />;
  } else {
    // Remote video arrives with WebRTC media; until then, the design's placeholder figure.
    body = <VideoPlaceholder />;
  }

  const volumeNote = mutedForMe ? 'Muted for you' : volume !== DEFAULT_VOLUME ? `Volume ${volume}% for you` : null;
  const adjusted = mutedForMe || volume !== DEFAULT_VOLUME;

  return (
    <article className={speaking ? 'tile speaking' : 'tile'} aria-label={label}>
      {body}
      <div className="tile-actions">
        {!p.isSelf && (
          <>
            <button
              type="button"
              aria-label={`Volume for ${p.displayName}`}
              aria-expanded={volumeOpen}
              aria-pressed={adjusted}
              onClick={() => setVolumeOpen((v) => !v)}
            >
              <Icon name={mutedForMe ? 'volumeOff' : 'volume'} size={16} />
            </button>
            <button
              type="button"
              aria-label={`Hide ${p.displayName}'s video for you`}
              aria-pressed={hiddenForMe}
              onClick={props.onToggleHide}
            >
              <Icon name="eyeOff" size={16} />
            </button>
          </>
        )}
        <button
          type="button"
          aria-label={focused ? 'Back to grid' : `Focus on ${p.displayName}`}
          aria-pressed={focused}
          onClick={props.onToggleFocus}
        >
          <Icon name="focus" size={16} />
        </button>
      </div>

      {volumeOpen && !p.isSelf && (
        <VolumePopover
          name={p.displayName}
          volume={volume}
          muted={mutedForMe}
          onVolume={props.onVolume}
          onToggleMute={props.onToggleMute}
          onClose={() => setVolumeOpen(false)}
        />
      )}

      <div className="tile-label">
        <span className="name">
          {!p.micOn ? (
            <Icon name="micOff" size={16} className="mic-off" label="Microphone off" />
          ) : (
            <LevelBars level={mutedForMe ? 0 : level} />
          )}
          {speaking && <span className="sr-only">Speaking</span>}
          {label}
        </span>
        {volumeNote && <span className="note">{volumeNote}</span>}
      </div>
    </article>
  );
}

/** Only changes what you hear. Above 100 % boosts a quiet person. */
function VolumePopover(props: {
  name: string;
  volume: number;
  muted: boolean;
  onVolume: (percent: number) => void;
  onToggleMute: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onClose = useRef(props.onClose);
  onClose.current = props.onClose;

  // Close on Escape, or when clicking anywhere outside this tile.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.parentElement?.contains(e.target as Node)) onClose.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose.current();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const id = `volume-${props.name.replace(/\W+/g, '-')}`;
  return (
    <div
      ref={ref}
      className="card volume-popover"
      role="dialog"
      aria-label={`${props.name}'s volume`}
    >
      <div className="popover-head">
        <label htmlFor={id} style={{ fontWeight: 600 }}>
          {props.name}'s volume
        </label>
        <output htmlFor={id} className="muted">
          {props.volume}%
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={MAX_VOLUME}
        step={5}
        value={props.volume}
        disabled={props.muted}
        aria-valuetext={`${props.volume}%`}
        onChange={(e) => props.onVolume(Number(e.target.value))}
      />
      <div className="range-scale muted small" aria-hidden="true">
        <span>0%</span>
        <span>100%</span>
        <span>200%</span>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="btn btn-sm" aria-pressed={props.muted} onClick={props.onToggleMute} style={{ flex: 1 }}>
          {props.muted ? 'Unmute for me' : 'Mute for me'}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={props.volume === DEFAULT_VOLUME}
          onClick={() => props.onVolume(DEFAULT_VOLUME)}
          style={{ flex: 1 }}
        >
          Reset to 100%
        </button>
      </div>
      <span className="muted small">Only you hear the change.</span>
    </div>
  );
}
