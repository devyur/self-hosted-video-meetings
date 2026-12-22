import { DEFAULT_HOST_SETTINGS } from '../../../../backend/src/shared/rules';
import type { BackupSettings, HostSettings, RoomType } from '../types';

export const MB = 1024 * 1024;
export const GB = 1024 * MB;
const MINUTE = 60_000;

export interface SeedParticipant {
  id: string;
  displayName: string;
  micOn: boolean;
  camOn: boolean;
}

export interface SeedRoom {
  id: string;
  token: string;
  name: string;
  type: RoomType;
  maxParticipants: number;
  /** Plain text in the mock only. The real server keeps a salted hash, never the password. */
  password: string | null;
  participants: SeedParticipant[];
  activeSpeakerId: string | null;
  /** Minutes ago the room became empty (temporary rooms). */
  emptyForMinutes?: number;
  messages: Array<{ participantId: string; senderName: string; text: string; minutesAgo: number }>;
  files: Array<{ name: string; sizeBytes: number; uploadedBy: string; minutesAgo: number }>;
}

/** Sample content that matches the approved design. */
export const SEED_ROOMS: SeedRoom[] = [
  {
    id: 'room_friday',
    token: 'fq8Zr2LkP0xa',
    name: 'Friday catch-up',
    type: 'persistent',
    maxParticipants: 4,
    password: 'friday',
    participants: [
      { id: 'p_sam', displayName: 'Sam Rivera', micOn: true, camOn: true },
      { id: 'p_maya', displayName: 'Maya Chen', micOn: true, camOn: false },
      { id: 'p_leo', displayName: 'Leo Novak', micOn: false, camOn: true },
    ],
    activeSpeakerId: 'p_sam',
    messages: [
      { participantId: 'p_sam', senderName: 'Sam Rivera', text: 'Can everyone hear me okay?', minutesAgo: 6 },
      {
        participantId: 'p_maya',
        senderName: 'Maya Chen',
        text: "Loud and clear. Camera stays off for now, the light here is terrible.",
        minutesAgo: 5,
      },
      { participantId: 'p_leo', senderName: 'Leo Novak', text: 'Got the trip plan, thanks.', minutesAgo: 2 },
    ],
    files: [
      { name: 'trip-plan.pdf', sizeBytes: 2.4 * MB, uploadedBy: 'Sam Rivera', minutesAgo: 3 },
      { name: 'route-map.png', sizeBytes: 6.1 * MB, uploadedBy: 'Maya Chen', minutesAgo: 1 },
      { name: 'shared-budget.xlsx', sizeBytes: 184 * 1024, uploadedBy: 'Sam Rivera', minutesAgo: 10 },
    ],
  },
  {
    id: 'room_sunday',
    token: 'Hm3sV9qTt7Wd',
    name: 'Family Sunday',
    type: 'persistent',
    maxParticipants: 6,
    password: 'sunday',
    participants: [],
    activeSpeakerId: null,
    messages: [],
    files: [{ name: 'holiday-photos.zip', sizeBytes: 48.2 * MB, uploadedBy: 'Grandma', minutesAgo: 7 * 24 * 60 }],
  },
  {
    id: 'room_quick',
    token: 'Qc4nB8yUe1Ko',
    name: 'Quick call',
    type: 'temporary',
    maxParticipants: 2,
    password: null,
    participants: [
      { id: 'p_dana', displayName: 'Dana', micOn: true, camOn: true },
      { id: 'p_chris', displayName: 'Chris', micOn: true, camOn: false },
    ],
    activeSpeakerId: 'p_dana',
    messages: [],
    files: [],
  },
  {
    id: 'room_games',
    token: 'Bg7wX2mRp5Js',
    name: 'Board game night',
    type: 'temporary',
    maxParticipants: 4,
    password: null,
    participants: [],
    activeSpeakerId: null,
    emptyForMinutes: 3,
    messages: [],
    files: [],
  },
];

/** The server's defaults for a new database (#5), so the mock starts where the real server does. */
export const SEED_SETTINGS: HostSettings = { ...DEFAULT_HOST_SETTINGS };

export function seedBackup(now: number): BackupSettings {
  return { enabled: true, folder: 'D:\\Backups\\Meetings', lastRunAt: new Date(now - 60 * MINUTE).toISOString() };
}

/** Chat lines remote participants post when activity simulation is on. */
export const SIMULATED_LINES = [
  'Sounds good to me.',
  'One sec, my coffee is getting cold.',
  'Can you put that in the files?',
  'Ha, agreed.',
  "I'll check and get back to you.",
];
