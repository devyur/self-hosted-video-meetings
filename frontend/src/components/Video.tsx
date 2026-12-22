import { useEffect, useRef } from 'react';
import { avatarColour, initials } from '../lib/format';

/** Plays a local MediaStream, muted so you never hear yourself. */
export function LocalVideo({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return <video ref={ref} className="video-fill" autoPlay playsInline muted />;
}

/**
 * Stand-in for a remote participant's video until WebRTC media is wired up:
 * a figure on the tile colour, as in the design.
 */
export function VideoPlaceholder() {
  return (
    <svg className="figure" viewBox="0 0 200 150" preserveAspectRatio="xMidYMax meet" aria-hidden="true">
      <circle cx="100" cy="62" r="27" />
      <path d="M44 150c5-34 28-50 56-50s51 16 56 50z" />
    </svg>
  );
}

export function Avatar({ name, size = 96 }: { name: string; size?: number }) {
  return (
    <div
      className="avatar"
      style={{ width: size, height: size, fontSize: Math.round(size / 3), background: avatarColour(name) }}
      aria-hidden="true"
    >
      {initials(name)}
    </div>
  );
}

/** Five small bars beside a name showing how loud that person is right now. */
export function LevelBars({ level }: { level: number }) {
  const heights = [5, 8, 11, 14, 17];
  const lit = level < 0.04 ? 0 : Math.max(1, Math.round(level * heights.length));
  return (
    <span className="level-bars" aria-hidden="true" data-lit={lit}>
      {heights.map((h, i) => (
        <span key={h} className={i < lit ? 'on' : undefined} style={{ height: h }} />
      ))}
    </span>
  );
}

export function MicMeter({ level, bars = 12 }: { level: number; bars?: number }) {
  const lit = Math.round(level * bars);
  return (
    <div className="meter" aria-hidden="true">
      {Array.from({ length: bars }, (_, i) => (
        <span key={i} className={i < lit ? 'on' : undefined} />
      ))}
    </div>
  );
}
