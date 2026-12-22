const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;

/** 184 KB, 2.4 MB, 1.24 GB. */
export function formatBytes(bytes: number): string {
  if (bytes >= GB) return `${trim(bytes / GB, 2)} GB`;
  if (bytes >= MB) return `${trim(bytes / MB, 1)} MB`;
  if (bytes >= KB) return `${Math.round(bytes / KB)} KB`;
  return `${bytes} B`;
}

function trim(value: number, digits: number) {
  return String(Number(value.toFixed(digits)));
}

/** 19:05 in the viewer's locale. */
export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** "Today 19:05" or "14 Dec". */
export function formatDay(iso: string, now = Date.now()): string {
  const date = new Date(iso);
  if (new Date(now).toDateString() === date.toDateString()) return `Today ${formatTime(iso)}`;
  return date.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

/** "1 h 12 min", "8 min", "less than a minute". */
export function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'less than a minute';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const letters = parts.length === 1 ? parts[0].slice(0, 1) : parts[0][0] + parts[parts.length - 1][0];
  return letters.toUpperCase();
}

/** A stable avatar colour per name. All pass 4.5:1 against white text. */
const AVATAR_COLOURS = ['#5B6B80', '#5F55A6', '#2F7565', '#85633A', '#8A4A6B', '#3D6A9A'];
export function avatarColour(seed: string): string {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return AVATAR_COLOURS[Math.abs(hash) % AVATAR_COLOURS.length];
}
