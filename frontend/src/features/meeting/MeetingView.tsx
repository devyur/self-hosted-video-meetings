import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { StateCard } from '../../components/StateCard';
import { UI_CONFIG } from '../../config/ui';
import { saveDisplayName } from '../../lib/displayName';
import type { ConnectionInfo, MeetingSession } from '../../services';
import { useLocalMedia, type DeviceChoice } from '../room/useLocalMedia';
import { ControlBar } from './ControlBar';
import { DEFAULT_VOLUME, ParticipantTile } from './ParticipantTile';
import { DevicesPopover, NamePopover } from './Popovers';
import { SidePanel, type PanelTab } from './SidePanel';
import { useMeeting } from './useMeeting';

export const RETRY_SECONDS = 5;

interface MeetingViewProps {
  session: MeetingSession;
  initialDevices: DeviceChoice;
  onLeft: () => void;
}

export function MeetingView({ session, initialDevices, onLeft }: MeetingViewProps) {
  const [panel, setPanel] = useState<PanelTab | null>('chat');
  const state = useMeeting(session, { chatVisible: panel === 'chat' });
  const snap = session.snapshot;
  const self = state.participants.find((p) => p.isSelf);
  const micOn = self?.micOn ?? false;
  const camOn = self?.camOn ?? false;

  const [devices, setDevices] = useState<DeviceChoice>(initialDevices);
  const media = useLocalMedia(camOn, micOn, devices);

  const [layout, setLayout] = useState<'grid' | 'focus'>('grid');
  const [focusId, setFocusId] = useState<string | null>(null);
  const [popover, setPopover] = useState<'devices' | 'name' | null>(null);
  const [mutedForMe, setMutedForMe] = useState<Set<string>>(new Set());
  const [volumes, setVolumes] = useState<Record<string, number>>({});
  const [levels, setLevels] = useState<Record<string, number>>({});
  const [hiddenForMe, setHiddenForMe] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => session.watchAudioLevels(setLevels), [session]);

  // Leave the room whenever this page goes away (Back button, another page, closing the
  // tab), not only via the Leave button, so the seat is freed. The short delay lets React's
  // development double-mount keep the session; a real unmount still leaves.
  const pendingLeave = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    clearTimeout(pendingLeave.current);
    const leaveQuietly = () => void session.leave().catch(() => {});
    window.addEventListener('pagehide', leaveQuietly);
    return () => {
      window.removeEventListener('pagehide', leaveQuietly);
      pendingLeave.current = setTimeout(leaveQuietly, 0);
    };
  }, [session]);

  // Focus the chosen person; if they left, the active speaker; else the first tile.
  const focusTarget =
    state.participants.find((p) => p.id === focusId) ?? state.participants.find((p) => p.id === state.activeSpeakerId);
  const focused = layout === 'focus' ? (focusTarget ?? state.participants[0]) : undefined;
  const ordered = focused ? [focused, ...state.participants.filter((p) => p.id !== focused.id)] : state.participants;

  const toggleIn = (set: Set<string>, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };

  const run = async (action: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await action();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'That did not work.');
    }
  };

  const leave = async () => {
    try {
      await session.leave();
    } catch {
      /* leaving works locally even if the host is unreachable */
    }
    onLeft();
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(snap.joinUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copy this invite link:', snap.joinUrl);
    }
  };

  const count = state.participants.length;
  const stageClass = ['stage', focused ? 'focus' : '', !focused && count === 1 ? 'count-1' : ''].filter(Boolean).join(' ');

  return (
    <div className="meeting">
      <header className="meeting-header">
        <h1>{snap.roomName}</h1>
        <span className="chip">{snap.roomType === 'persistent' ? 'Persistent room' : 'Temporary room'}</span>
        {snap.hasPassword && (
          <span className="chip">
            <Icon name="lock" size={14} />
            Password
          </span>
        )}
        <span className="spacer" />
        <ConnectionPill connection={state.connection} />
        <span className="muted" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          <Icon name="users" size={16} />
          {count} of {snap.maxParticipants}
        </span>
        <button type="button" className="btn btn-primary" style={{ height: 40, fontSize: 13 }} onClick={() => void copyLink()}>
          <Icon name="link" size={16} />
          {copied ? 'Link copied' : 'Copy invite link'}
        </button>
      </header>

      <div className={`meeting-main bar-${UI_CONFIG.controlBarPosition}`}>
        <div className={UI_CONFIG.panelSide === 'left' ? 'stage-row panel-left' : 'stage-row'}>
          <section className={stageClass} aria-label="Participants">
            {ordered.map((p, i) => (
              <ParticipantTile
                key={p.id}
                participant={p}
                speaking={p.id === state.activeSpeakerId}
                small={!!focused && i > 0}
                stream={p.isSelf ? media.stream : null}
                level={p.isSelf ? media.level : (levels[p.id] ?? 0)}
                volume={volumes[p.id] ?? DEFAULT_VOLUME}
                onVolume={(v) => setVolumes((all) => ({ ...all, [p.id]: v }))}
                mutedForMe={mutedForMe.has(p.id)}
                hiddenForMe={hiddenForMe.has(p.id)}
                focused={focused?.id === p.id}
                onToggleMute={() => setMutedForMe((s) => toggleIn(s, p.id))}
                onToggleHide={() => setHiddenForMe((s) => toggleIn(s, p.id))}
                onToggleFocus={() => {
                  if (focused?.id === p.id) {
                    setLayout('grid');
                  } else {
                    setLayout('focus');
                    setFocusId(p.id);
                  }
                }}
              />
            ))}

            <div className="toasts" aria-live="polite">
              {state.notices.map((n) => (
                <div key={n.id} className="toast">
                  <Icon name={n.icon} size={16} />
                  {n.text}
                </div>
              ))}
              {actionError && (
                <div className="toast" role="alert">
                  {actionError}
                </div>
              )}
            </div>

            {popover === 'devices' && (
              <DevicesPopover
                devices={media.devices}
                choice={devices}
                onChange={setDevices}
                canChooseSpeaker={media.canChooseSpeaker}
                level={media.level}
                onClose={() => setPopover(null)}
              />
            )}
            {popover === 'name' && self && (
              <NamePopover
                name={self.displayName}
                onSave={async (name) => {
                  await session.rename(name);
                  saveDisplayName(name);
                }}
                onClose={() => setPopover(null)}
              />
            )}

            <ConnectionOverlay session={session} connection={state.connection} onLeave={() => void leave()} />
          </section>

          {panel && (
            <SidePanel
              tab={panel}
              onTab={setPanel}
              onClose={() => setPanel(null)}
              session={session}
              messages={state.messages}
              files={state.files}
              storage={state.storage}
              maxFileBytes={snap.maxFileBytes}
              roomName={snap.roomName}
            />
          )}
        </div>

        <ControlBar
          micOn={micOn}
          camOn={camOn}
          layout={focused ? 'focus' : 'grid'}
          panelOpen={!!panel}
          popover={popover}
          onToggleMic={() => void run(() => session.setMedia({ micOn: !micOn, camOn }))}
          onToggleCam={() => void run(() => session.setMedia({ micOn, camOn: !camOn }))}
          onToggleDevices={() => setPopover((p) => (p === 'devices' ? null : 'devices'))}
          onToggleLayout={() => setLayout((l) => (l === 'grid' ? 'focus' : 'grid'))}
          onTogglePanel={() => setPanel((p) => (p ? null : 'chat'))}
          onToggleName={() => setPopover((p) => (p === 'name' ? null : 'name'))}
          onLeave={() => void leave()}
        />
      </div>
    </div>
  );
}

function ConnectionPill({ connection }: { connection: ConnectionInfo }) {
  const label = { connected: 'Connected', reconnecting: 'Reconnecting', disconnected: 'Disconnected' }[connection.state];
  return (
    <div className={`conn-pill ${connection.state}`} role="status">
      <span className="dot" />
      <span style={{ fontWeight: 500 }}>{label}</span>
      {connection.state === 'connected' && connection.latencyMs !== null && (
        <span className="muted">
          {connection.latencyMs} ms · {connection.quality}
        </span>
      )}
    </div>
  );
}

/** Reconnecting banner, or a lost-connection card that retries on its own. */
function ConnectionOverlay({
  session,
  connection,
  onLeave,
}: {
  session: MeetingSession;
  connection: ConnectionInfo;
  onLeave: () => void;
}) {
  const [secondsLeft, setSecondsLeft] = useState(RETRY_SECONDS);
  const [trying, setTrying] = useState(false);
  const down = connection.state !== 'connected';

  const retry = async () => {
    setTrying(true);
    try {
      await session.reconnect();
    } catch {
      /* still down; the countdown starts again */
    } finally {
      setTrying(false);
      setSecondsLeft(RETRY_SECONDS);
    }
  };

  useEffect(() => {
    if (!down || trying) return;
    if (secondsLeft <= 0) {
      void retry();
      return;
    }
    const t = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [down, trying, secondsLeft]); // retry only reads the session, which never changes here

  useEffect(() => {
    if (!down) setSecondsLeft(RETRY_SECONDS);
  }, [down]);

  if (connection.state === 'reconnecting') {
    const detail =
      connection.packetLossPct !== null && connection.latencyMs !== null
        ? ` · ${connection.packetLossPct}% packet loss · ${connection.latencyMs} ms`
        : '';
    return (
      <div className="banner" role="status">
        <Icon name="refresh" size={18} />
        Reconnecting… your connection dropped{detail}
      </div>
    );
  }

  if (connection.state === 'disconnected') {
    return (
      <div className="lost-overlay">
        <StateCard
          icon="wifiOff"
          tone="danger"
          eyebrow="Host offline"
          title="Connection to the host was lost"
          actions={
            <>
              <button type="button" className="btn btn-primary" disabled={trying} onClick={() => void retry()}>
                Rejoin now
              </button>
              <button type="button" className="btn" onClick={onLeave}>
                Leave
              </button>
            </>
          }
        >
          <p>
            The host's server stopped responding. It restarts on its own after a crash, so we keep trying. Shared files are
            safe on the host PC.
          </p>
          <span className="muted small">{trying ? 'Trying now…' : `Next try in ${secondsLeft} s`}</span>
        </StateCard>
      </div>
    );
  }

  return null;
}
