import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { StateScreen } from '../../components/StateCard';
import { saveDisplayName } from '../../lib/displayName';
import { isServiceError, useServices, type MeetingSession, type RoomPreview } from '../../services';
import { MeetingView } from '../meeting/MeetingView';
import { PreJoin, type PreJoinResult } from './PreJoin';
import type { DeviceChoice } from './useLocalMedia';

type Phase =
  | { kind: 'loading' }
  | { kind: 'unavailable'; reason: 'not_found' | 'server_unavailable' | 'other'; message: string }
  | { kind: 'prejoin'; preview: RoomPreview }
  | { kind: 'full'; preview: RoomPreview; message: string }
  | { kind: 'in-call'; session: MeetingSession; devices: DeviceChoice }
  | { kind: 'left'; roomName: string };

type JoinError = { field: 'password' | 'name' | 'form'; message: string } | null;

/** /r/:token — pre-join, then the meeting, plus every way that can go wrong. */
export function RoomPage() {
  const { token = '' } = useParams();
  const { backend } = useServices();
  // Opened from the host dashboard: offer the way back. Guests arrive by link and never see it.
  const fromDashboard = (useLocation().state as { fromDashboard?: boolean } | null)?.fromDashboard === true;
  const backLink = fromDashboard ? (
    <Link className="btn" to="/dashboard">
      Back to dashboard
    </Link>
  ) : null;
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [joinError, setJoinError] = useState<JoinError>(null);

  const loadPreview = useCallback(async () => {
    setPhase({ kind: 'loading' });
    try {
      const preview = await backend.rooms.getPreview(token);
      setPhase({ kind: 'prejoin', preview });
    } catch (error) {
      const reason = isServiceError(error, 'not_found') ? 'not_found' : isServiceError(error, 'server_unavailable') ? 'server_unavailable' : 'other';
      setPhase({ kind: 'unavailable', reason, message: error instanceof Error ? error.message : 'Something went wrong.' });
    }
  }, [backend, token]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  const join = async (preview: RoomPreview, { request, devices }: PreJoinResult) => {
    setBusy(true);
    setJoinError(null);
    try {
      const session = await backend.rooms.join(token, request);
      saveDisplayName(request.displayName);
      setPhase({ kind: 'in-call', session, devices });
    } catch (error) {
      if (isServiceError(error, 'wrong_password')) {
        setJoinError({ field: 'password', message: "That password doesn't match. Ask whoever sent you the link." });
      } else if (isServiceError(error, 'invalid_input')) {
        setJoinError({ field: 'name', message: error.message });
      } else if (isServiceError(error, 'room_full')) {
        setPhase({ kind: 'full', preview, message: error.message });
      } else if (isServiceError(error, 'not_found') || isServiceError(error, 'server_unavailable')) {
        setPhase({ kind: 'unavailable', reason: error.code as 'not_found' | 'server_unavailable', message: error.message });
      } else {
        setJoinError({ field: 'form', message: 'Could not join. Try again.' });
      }
    } finally {
      setBusy(false);
    }
  };

  switch (phase.kind) {
    case 'loading':
      return (
        <main className="state-screen" aria-busy="true">
          <span className="muted">Opening the room…</span>
        </main>
      );
    case 'unavailable':
      return phase.reason === 'not_found' ? (
        <StateScreen icon="link" tone="warn" title="This link doesn't work">
          <p>The room doesn't exist, or it was a temporary room that has ended. Ask whoever sent you the link for a new one.</p>
        </StateScreen>
      ) : (
        <StateScreen
          icon="wifiOff"
          tone="danger"
          title="The host isn't reachable"
          actions={
            <button className="btn btn-primary" onClick={() => void loadPreview()}>
              Try again
            </button>
          }
        >
          <p>
            {phase.reason === 'server_unavailable'
              ? "The meeting runs on the host's computer, and it isn't responding right now. It may be off or restarting."
              : phase.message}
          </p>
        </StateScreen>
      );
    case 'full':
      return (
        <StateScreen
          icon="users"
          tone="warn"
          eyebrow="Room full"
          title="This room is full"
          actions={
            <>
              <button className="btn btn-primary" onClick={() => void loadPreview()}>
                Try again
              </button>
              {backLink}
            </>
          }
        >
          <p>{phase.message} You can try again when someone leaves.</p>
        </StateScreen>
      );
    case 'prejoin':
      return (
        <PreJoin
          preview={phase.preview}
          busy={busy}
          error={joinError}
          onJoin={(r) => void join(phase.preview, r)}
          backLink={backLink}
        />
      );
    case 'in-call':
      return (
        <MeetingView
          session={phase.session}
          initialDevices={phase.devices}
          onLeft={() => setPhase({ kind: 'left', roomName: phase.session.snapshot.roomName })}
        />
      );
    case 'left':
      return (
        <StateScreen
          icon="leave"
          title={`You left ${phase.roomName}`}
          actions={
            <>
              <button className="btn btn-primary" onClick={() => void loadPreview()}>
                Rejoin
              </button>
              {backLink}
            </>
          }
        >
          <p>Your camera and microphone are off.</p>
        </StateScreen>
      );
  }
}
