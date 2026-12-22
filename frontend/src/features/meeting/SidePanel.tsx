import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { Icon } from '../../components/Icon';
import { formatBytes, formatTime } from '../../lib/format';
import { saveBlob } from '../../lib/saveBlob';
import type { ChatMessage, MeetingSession, RoomStorage, SharedFile } from '../../services';

export type PanelTab = 'chat' | 'files';

interface SidePanelProps {
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  onClose: () => void;
  session: MeetingSession;
  messages: ChatMessage[];
  files: SharedFile[];
  storage: RoomStorage;
  maxFileBytes: number;
  roomName: string;
}

export function SidePanel(props: SidePanelProps) {
  const { tab, onTab } = props;
  return (
    <aside className="card side-panel" aria-label="Chat and files">
      <div className="panel-tabs" role="tablist">
        <button type="button" role="tab" id="tab-chat" aria-selected={tab === 'chat'} aria-controls="panel-chat" onClick={() => onTab('chat')}>
          Chat
        </button>
        <button type="button" role="tab" id="tab-files" aria-selected={tab === 'files'} aria-controls="panel-files" onClick={() => onTab('files')}>
          Files · {props.files.length}
        </button>
        <span className="spacer" />
        <button type="button" className="icon-btn plain" aria-label="Close panel" onClick={props.onClose}>
          <Icon name="close" />
        </button>
      </div>
      {tab === 'chat' ? (
        <ChatTab session={props.session} messages={props.messages} />
      ) : (
        <FilesTab
          session={props.session}
          files={props.files}
          storage={props.storage}
          maxFileBytes={props.maxFileBytes}
          roomName={props.roomName}
        />
      )}
    </aside>
  );
}

function ChatTab({ session, messages }: { session: MeetingSession; messages: ChatMessage[] }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    try {
      await session.sendChat(text);
      setDraft('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Message not sent.');
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <div className="panel-body" id="panel-chat" role="tabpanel" aria-labelledby="tab-chat" ref={listRef}>
        {messages.length === 0 && <p className="muted">No messages yet. Messages disappear when the meeting ends.</p>}
        <ol aria-label="Messages" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {messages.map((m) => (
            <li key={m.id} className="message">
              <div className="meta">
                <strong>{m.senderName}</strong>
                <time className="muted small" dateTime={m.sentAt}>
                  {formatTime(m.sentAt)}
                </time>
              </div>
              <div className="text">{m.text}</div>
            </li>
          ))}
        </ol>
      </div>
      {error && (
        <span className="error-text" role="alert" style={{ padding: '0 12px' }}>
          {error}
        </span>
      )}
      <form className="composer" onSubmit={send}>
        <label className="sr-only" htmlFor="chat-input">
          Message
        </label>
        <input
          id="chat-input"
          placeholder="Write a message"
          value={draft}
          maxLength={2000}
          autoComplete="off"
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" aria-label="Send" disabled={sending || !draft.trim()}>
          <Icon name="send" />
        </button>
      </form>
    </>
  );
}

function extension(name: string) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1, dot + 5).toUpperCase() : 'FILE';
}

function FilesTab(props: { session: MeetingSession; files: SharedFile[]; storage: RoomStorage; maxFileBytes: number; roomName: string }) {
  const { session, files, storage, maxFileBytes } = props;
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const upload = async (list: FileList | File[]) => {
    setError(null);
    for (const file of Array.from(list)) {
      if (file.size > maxFileBytes) {
        setError(`${file.name} is ${formatBytes(file.size)}. Files can be up to ${formatBytes(maxFileBytes)}.`);
        continue;
      }
      setUploading(file.name);
      try {
        await session.uploadFile(file);
      } catch (err) {
        setError(`${file.name}: ${err instanceof Error ? err.message : 'upload failed.'}`);
      }
    }
    setUploading(null);
  };

  const download = async (file: SharedFile) => {
    try {
      saveBlob(await session.downloadFile(file.id), file.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    }
  };

  const downloadAll = async () => {
    try {
      saveBlob(await session.downloadAllFiles(), `${props.roomName} files.zip`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
  };

  const usedPct = Math.min(100, (storage.usedBytes / storage.limitBytes) * 100);

  return (
    <div className="panel-body" id="panel-files" role="tabpanel" aria-labelledby="tab-files" style={{ gap: 14 }}>
      <div
        className={dragOver ? 'dropzone over' : 'dropzone'}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        <Icon name="upload" />
        <div>
          Drop files here or{' '}
          <button type="button" className="link-btn" onClick={() => inputRef.current?.click()}>
            browse
          </button>
        </div>
        <div className="muted small">Up to {formatBytes(maxFileBytes)} per file · stored on the host PC</div>
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          aria-label="Upload files"
          onChange={(e) => {
            if (e.target.files?.length) void upload(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      {uploading && (
        <span className="muted small" role="status">
          Uploading {uploading}…
        </span>
      )}
      {error && (
        <span className="error-text" role="alert">
          {error}
        </span>
      )}

      {files.length === 0 && <p className="muted">No files shared yet.</p>}
      <ul aria-label="Shared files" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
        {files.map((f) => (
          <li key={f.id} className="file-row">
            <div className="file-ext" aria-hidden="true">
              {extension(f.name)}
            </div>
            <div className="info">
              <div className="name" title={f.name}>
                {f.name}
              </div>
              <div className="muted small">
                {formatBytes(f.sizeBytes)} · {f.uploadedBy} · {formatTime(f.uploadedAt)}
              </div>
            </div>
            <button type="button" className="icon-btn" aria-label={`Download ${f.name}`} onClick={() => void download(f)}>
              <Icon name="download" size={16} />
            </button>
          </li>
        ))}
      </ul>

      <div style={{ flex: 1 }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div className="muted small" style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span>Room storage</span>
          <span>
            {formatBytes(storage.usedBytes)} of {formatBytes(storage.limitBytes)}
          </span>
        </div>
        <div className="bar" role="progressbar" aria-label="Room storage used" aria-valuenow={Math.round(usedPct)} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${usedPct}%` }} />
        </div>
      </div>
      <button type="button" className="btn" disabled={files.length === 0} onClick={() => void downloadAll()}>
        <Icon name="download" size={16} />
        Download all as ZIP
      </button>
    </div>
  );
}
