import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../../components/Icon';
import { formatBytes, formatDay, formatDuration } from '../../lib/format';
import {
  useServices,
  type BackupSettings,
  type HostFile,
  type HostSettings,
  type RoomSummary,
  type RoomType,
  type ServerStatus,
  type StorageOverview,
} from '../../services';

const MB = 1024 * 1024;
const GB = 1024 * MB;

interface DashboardData {
  status: ServerStatus;
  rooms: RoomSummary[];
  files: HostFile[];
  storage: StorageOverview;
  settings: HostSettings;
  backup: BackupSettings;
}

/** /dashboard — the host's control panel, served to the host PC only. */
export function DashboardPage() {
  const { backend } = useServices();
  const host = backend.host;
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const refresh = useCallback(async () => {
    try {
      const [status, rooms, files, storage, settings, backup] = await Promise.all([
        host.getStatus(),
        host.listRooms(),
        host.listFiles(),
        host.getStorage(),
        host.getSettings(),
        host.getBackup(),
      ]);
      setData({ status, rooms, files, storage, settings, backup });
      setNow(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the dashboard.');
    }
  }, [host]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  /** Runs a host action, shows its error if any, then reloads everything. */
  const act = async (action: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    let ok = true;
    try {
      await action();
    } catch (err) {
      ok = false;
      setError(err instanceof Error ? err.message : 'That did not work.');
    }
    await refresh();
    return ok;
  };

  if (!data) {
    return (
      <main className="state-screen" aria-busy={!error}>
        <span className={error ? 'error-text' : 'muted'}>{error ?? 'Loading dashboard…'}</span>
      </main>
    );
  }

  const { status, rooms, files, storage, settings, backup } = data;
  const running = status.state === 'running';
  const persistent = rooms.filter((r) => r.type === 'persistent').length;

  return (
    <div className="dashboard">
      <nav className="dash-nav" aria-label="Dashboard">
        <div className="dash-brand">
          <span className="logo">
            <Icon name="video" size={18} />
          </span>
          Video meetings
        </div>
        <a href="#rooms">Rooms</a>
        <a href="#files">Files</a>
        <a href="#storage">Storage and backup</a>
        <a href="#settings">Limits</a>
        <span className="spacer" />
        <span className="muted small" style={{ padding: 12 }}>
          This dashboard only opens on the host PC.
        </span>
      </nav>

      <main className="dash-main">
        <div className="dash-head">
          <div>
            <h1>Host dashboard</h1>
            <p className="muted">Your PC hosts the rooms and stores shared files.</p>
          </div>
          {running ? (
            <>
              <button className="btn" onClick={() => void act(() => host.restartServer())}>
                Restart server
              </button>
              <button className="btn btn-danger" onClick={() => void act(() => host.stopServer())}>
                Stop server
              </button>
            </>
          ) : (
            <button className="btn btn-primary" onClick={() => void act(() => host.startServer())}>
              Start server
            </button>
          )}
        </div>

        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}

        <div className="stat-grid">
          <div className="card stat">
            <span className="eyebrow">Server</span>
            <div className="value">
              <span className="dot" style={running ? undefined : { background: 'var(--danger)' }} />
              {running ? 'Running' : status.state === 'restarting' ? 'Restarting' : 'Stopped'}
            </div>
            <span className="muted" style={{ fontSize: 13 }}>
              {running && status.startedAt ? `Up ${formatDuration(now - Date.parse(status.startedAt))}` : 'Guests cannot join'}
              {' · '}automatic restart {status.autoRestart ? 'on' : 'off'} · {status.crashesToday} crashes today
            </span>
          </div>
          <div className="card stat">
            <span className="eyebrow">Public access</span>
            <div className="value">{status.publicAddress ?? 'Not set up'}</div>
            <span className="muted" style={{ fontSize: 13 }}>
              {status.publicAddress ? 'Guests outside your network use this address' : 'Only devices on your home network can join for now'}
            </span>
          </div>
          <div className="card stat">
            <span className="eyebrow">Storage</span>
            <div className="value">
              {formatBytes(storage.usedBytes)}
              <span className="muted" style={{ fontSize: 14, fontWeight: 500 }}>
                of {formatBytes(storage.totalLimitBytes)}
              </span>
            </div>
            <UsageBar used={storage.usedBytes} limit={storage.totalLimitBytes} label="Total storage used" />
          </div>
        </div>

        <section id="rooms" className="dash-section" aria-label="Rooms">
          <div className="card">
            <div className="card-head">
              <h2>Rooms</h2>
              <span className="muted" style={{ fontSize: 13 }}>
                {persistent} persistent · {rooms.length - persistent} temporary
              </span>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col" style={{ width: '28%' }}>Room</th>
                    <th scope="col" style={{ width: '16%' }}>Type</th>
                    <th scope="col" style={{ width: '22%' }}>In call</th>
                    <th scope="col" style={{ width: '12%' }}>Password</th>
                    <th scope="col" style={{ width: '22%' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rooms.map((room) => (
                    <RoomRow key={room.id} room={room} now={now} onDelete={() => void act(() => host.deleteRoom(room.id))} />
                  ))}
                </tbody>
              </table>
              {rooms.length === 0 && <p className="muted" style={{ padding: '0 20px 20px' }}>No rooms yet. Create one to get a link.</p>}
            </div>
          </div>
          <CreateRoomForm defaultMax={settings.defaultMaxParticipants} onCreate={(input) => host.createRoom(input)} onCreated={refresh} />
        </section>

        <section id="files" className="dash-section" aria-label="Files and storage">
          <div className="card">
            <div className="card-head">
              <h2>Shared files</h2>
              <span className="muted" style={{ fontSize: 13 }}>
                Only you can delete files
              </span>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col" style={{ width: '34%' }}>File</th>
                    <th scope="col" style={{ width: '24%' }}>Room</th>
                    <th scope="col" style={{ width: '14%' }}>Size</th>
                    <th scope="col" style={{ width: '18%' }}>Uploaded</th>
                    <th scope="col" style={{ width: '10%' }}>
                      <span className="sr-only">Delete</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {files.map((f) => (
                    <tr key={f.id}>
                      <th scope="row" style={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
                        {f.name}
                      </th>
                      <td>{f.roomName}</td>
                      <td>{formatBytes(f.sizeBytes)}</td>
                      <td>{formatDay(f.uploadedAt, now)}</td>
                      <td>
                        <button
                          className="icon-btn danger"
                          aria-label={`Delete ${f.name}`}
                          onClick={() => {
                            if (window.confirm(`Delete ${f.name}? Everyone in ${f.roomName} loses access to it.`)) {
                              void act(() => host.deleteFile(f.id));
                            }
                          }}
                        >
                          <Icon name="trash" size={18} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {files.length === 0 && <p className="muted" style={{ padding: '0 20px 20px' }}>No files have been shared.</p>}
            </div>
          </div>

          <div id="storage" className="card side-card">
            <h2>Storage and backup</h2>
            {storage.rooms.map((r) => (
              <div key={r.roomId} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, gap: 8 }}>
                  <span>{r.roomName}</span>
                  <span className="muted">
                    {formatBytes(r.usedBytes)} of {formatBytes(r.limitBytes)}
                  </span>
                </div>
                <UsageBar used={r.usedBytes} limit={r.limitBytes} label={`${r.roomName} storage used`} />
              </div>
            ))}
            <div className="divider" />
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div id="backup-label" style={{ fontWeight: 500 }}>
                  Local backup
                </div>
                <div className="muted small" style={{ overflowWrap: 'anywhere' }}>
                  {backup.folder} · {backup.lastRunAt ? `last copy ${formatDay(backup.lastRunAt, now)}` : 'never run'}
                </div>
              </div>
              <button
                className="switch"
                role="switch"
                aria-checked={backup.enabled}
                aria-labelledby="backup-label"
                onClick={() => void act(() => host.setBackupEnabled(!backup.enabled))}
              >
                <span />
              </button>
            </div>
            <button className="btn" disabled={!backup.enabled} onClick={() => void act(() => host.runBackup())}>
              Back up now
            </button>
          </div>
        </section>

        <SettingsForm settings={settings} onSave={(s) => act(() => host.updateSettings(s))} />
      </main>
    </div>
  );
}

function UsageBar({ used, limit, label }: { used: number; limit: number; label: string }) {
  const pct = Math.min(100, (used / limit) * 100);
  return (
    <div className="bar" role="progressbar" aria-label={label} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      <span style={{ width: `${Math.max(pct, used > 0 ? 1 : 0)}%` }} />
    </div>
  );
}

function RoomRow({ room, now, onDelete }: { room: RoomSummary; now: number; onDelete: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(room.joinUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copy this link:', room.joinUrl);
    }
  };

  let inCall = `${room.participantCount} / ${room.maxParticipants}`;
  if (room.participantCount >= room.maxParticipants) inCall += ' · full';
  if (room.participantCount === 0 && room.expiresAt) {
    inCall = `Empty · removed in ${formatDuration(Math.max(0, Date.parse(room.expiresAt) - now))}`;
  }

  return (
    <tr>
      <th scope="row">{room.name}</th>
      <td>
        <span className={room.type === 'temporary' ? 'chip warn' : 'chip'}>{room.type === 'persistent' ? 'Persistent' : 'Temporary'}</span>
      </td>
      <td className={room.participantCount === 0 ? 'muted' : undefined}>{inCall}</td>
      <td>{room.hasPassword ? 'On' : 'Off'}</td>
      <td>
        <div className="actions">
          <button className="btn btn-sm" aria-label={`Copy link to ${room.name}`} onClick={() => void copy()}>
            {copied ? 'Copied' : 'Copy link'}
          </button>
          <Link
            className="btn btn-sm"
            to={new URL(room.joinUrl).pathname}
            state={{ fromDashboard: true }}
            aria-label={`Join ${room.name}`}
          >
            Join
          </Link>
          <button
            className="icon-btn danger"
            aria-label={`Delete ${room.name}`}
            onClick={() => {
              if (window.confirm(`Delete ${room.name}? Its link stops working. Shared files stay until you delete them.`)) onDelete();
            }}
          >
            <Icon name="trash" size={18} />
          </button>
        </div>
      </td>
    </tr>
  );
}

function CreateRoomForm(props: {
  defaultMax: number;
  onCreate: (input: { name: string; type: RoomType; maxParticipants: number; password?: string }) => Promise<RoomSummary>;
  onCreated: () => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [type, setType] = useState<RoomType>('persistent');
  const [max, setMax] = useState(String(props.defaultMax));
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<RoomSummary | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreated(null);
    setBusy(true);
    try {
      const room = await props.onCreate({ name, type, maxParticipants: Number(max), password: password || undefined });
      setCreated(room);
      setName('');
      setPassword('');
      await props.onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the room.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card side-card" onSubmit={submit} noValidate aria-labelledby="new-room-title">
      <h2 id="new-room-title">New room</h2>
      <label className="field">
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
      </label>
      <fieldset className="plain">
        <legend>Type</legend>
        <div className="segmented">
          <button type="button" aria-pressed={type === 'persistent'} onClick={() => setType('persistent')}>
            Persistent
          </button>
          <button type="button" aria-pressed={type === 'temporary'} onClick={() => setType('temporary')}>
            Temporary
          </button>
        </div>
        <span className="muted small">
          {type === 'persistent' ? 'Keeps its link and settings.' : 'Removed after 10 minutes with nobody in it.'}
        </span>
      </fieldset>
      <div className="two-col">
        <label className="field" style={{ flex: 1 }}>
          Max people
          <input type="number" min={2} max={16} value={max} onChange={(e) => setMax(e.target.value)} />
        </label>
        <label className="field" style={{ flex: 1.4 }}>
          Password (optional)
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </label>
      </div>
      {error && (
        <span className="error-text" role="alert">
          {error}
        </span>
      )}
      {created && (
        <span className="small" role="status" style={{ overflowWrap: 'anywhere' }}>
          Created {created.name}: {created.joinUrl}
        </span>
      )}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        Create room
      </button>
    </form>
  );
}

function SettingsForm({ settings, onSave }: { settings: HostSettings; onSave: (s: HostSettings) => Promise<boolean> }) {
  const [fileMb, setFileMb] = useState(String(settings.maxFileBytes / MB));
  const [roomMb, setRoomMb] = useState(String(settings.roomStorageBytes / MB));
  const [totalGb, setTotalGb] = useState(String(settings.totalStorageBytes / GB));
  const [maxPeople, setMaxPeople] = useState(String(settings.defaultMaxParticipants));
  const [saved, setSaved] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const ok = await onSave({
      maxFileBytes: Math.round(Number(fileMb) * MB),
      roomStorageBytes: Math.round(Number(roomMb) * MB),
      totalStorageBytes: Math.round(Number(totalGb) * GB),
      defaultMaxParticipants: Math.round(Number(maxPeople)),
    });
    setSaved(ok);
  };

  const numberField = (label: string, unit: string, value: string, set: (v: string) => void) => {
    const id = `limit-${label.toLowerCase().replace(/\W+/g, '-')}`;
    return (
      <div className="field">
        <label htmlFor={id}>{label}</label>
        <span className="unit-input">
          <input id={id} type="number" min={1} step="any" value={value} onChange={(e) => set(e.target.value)} />
          <span className="muted" aria-hidden="true">
            {unit}
          </span>
        </span>
      </div>
    );
  };

  return (
    <form id="settings" className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }} onSubmit={submit} aria-labelledby="limits-title">
      <h2 id="limits-title">Limits</h2>
      <div className="settings-grid">
        {numberField('Max file size', 'MB', fileMb, setFileMb)}
        {numberField('Storage per room', 'MB', roomMb, setRoomMb)}
        {numberField('Total storage', 'GB', totalGb, setTotalGb)}
        {numberField('Default max people', 'people', maxPeople, setMaxPeople)}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <button type="submit" className="btn btn-primary">
          Save limits
        </button>
        {saved && (
          <span className="muted small" role="status">
            Saved
          </span>
        )}
      </div>
    </form>
  );
}
