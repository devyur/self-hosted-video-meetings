import { describe, expect, it } from 'vitest';
import type { Participant, SessionSnapshot } from '../../services';
import { initialMeetingState, meetingReducer, type MeetingState } from './useMeeting';

const self: Participant = { id: 'me', displayName: 'Alex', micOn: true, camOn: true, isSelf: true };
const sam: Participant = { id: 'sam', displayName: 'Sam', micOn: true, camOn: true, isSelf: false };

function state(): MeetingState {
  const snapshot: SessionSnapshot = {
    roomId: 'r',
    roomName: 'Room',
    roomType: 'persistent',
    hasPassword: false,
    maxParticipants: 4,
    joinUrl: 'http://host.test/r/x',
    selfId: 'me',
    participants: [self, sam],
    activeSpeakerId: 'sam',
    messages: [],
    files: [],
    storage: { usedBytes: 0, limitBytes: 100 },
    maxFileBytes: 50,
    connection: { state: 'connected', quality: 'good', latencyMs: 30, packetLossPct: 0 },
  };
  return initialMeetingState(snapshot);
}

const ev = (s: MeetingState, event: Parameters<typeof meetingReducer>[1] & { type: 'event' }) => meetingReducer(s, event);

describe('meetingReducer', () => {
  it('adds a joiner with a notice, and ignores duplicates', () => {
    const maya: Participant = { id: 'maya', displayName: 'Maya', micOn: true, camOn: false, isSelf: false };
    let s = ev(state(), { type: 'event', event: { type: 'participant-joined', participant: maya } });
    s = ev(s, { type: 'event', event: { type: 'participant-joined', participant: maya } });
    expect(s.participants.map((p) => p.id)).toEqual(['me', 'sam', 'maya']);
    expect(s.notices.map((n) => n.text)).toEqual(['Maya joined']);
  });

  it('removes a leaver, clears them as speaker and says so', () => {
    const s = ev(state(), { type: 'event', event: { type: 'participant-left', participantId: 'sam' } });
    expect(s.participants.map((p) => p.id)).toEqual(['me']);
    expect(s.activeSpeakerId).toBeNull();
    expect(s.notices[0].text).toBe('Sam left');
  });

  it('notifies about others’ messages and files, not your own', () => {
    let s = state();
    const msg = (id: string, participantId: string, senderName: string) => ({
      type: 'event' as const,
      event: { type: 'chat-message' as const, message: { id, participantId, senderName, text: 'hi', sentAt: '' } },
    });
    s = ev(s, msg('1', 'me', 'Alex'));
    s = ev(s, msg('2', 'sam', 'Sam'));
    s = ev(s, msg('2', 'sam', 'Sam'));
    expect(s.messages.map((m) => m.id)).toEqual(['1', '2']);
    expect(s.notices.map((n) => n.text)).toEqual(['New message from Sam']);

    const upload = (id: string, uploadedBy: string) => ({
      type: 'event' as const,
      event: {
        type: 'file-uploaded' as const,
        file: { id, roomId: 'r', name: `${id}.txt`, sizeBytes: 5, uploadedBy, uploadedAt: '' },
        storage: { usedBytes: 5, limitBytes: 100 },
      },
    });
    s = ev(s, upload('mine', 'Alex'));
    s = ev(s, upload('theirs', 'Sam'));
    expect(s.files.map((f) => f.id)).toEqual(['theirs', 'mine']);
    expect(s.storage.usedBytes).toBe(5);
    expect(s.notices.at(-1)?.text).toBe('Sam uploaded theirs.txt');
  });

  it('keeps at most three notices and dismisses by id', () => {
    let s = state();
    for (const name of ['A', 'B', 'C', 'D']) {
      s = ev(s, { type: 'event', event: { type: 'participant-joined', participant: { ...sam, id: name, displayName: name } } });
    }
    expect(s.notices.map((n) => n.text)).toEqual(['B joined', 'C joined', 'D joined']);
    s = meetingReducer(s, { type: 'dismiss', id: s.notices[0].id });
    expect(s.notices.map((n) => n.text)).toEqual(['C joined', 'D joined']);
  });

  it('dismisses every notice of one kind', () => {
    let s = state();
    const msg = { id: 'm', participantId: 'sam', senderName: 'Sam', text: 'hi', sentAt: '' };
    s = ev(s, { type: 'event', event: { type: 'chat-message', message: msg } });
    s = ev(s, { type: 'event', event: { type: 'participant-left', participantId: 'sam' } });
    s = meetingReducer(s, { type: 'dismiss-kind', kind: 'chat' });
    expect(s.notices.map((n) => n.kind)).toEqual(['leave']);
  });

  it('applies updates, speaker changes and connection changes', () => {
    let s = ev(state(), { type: 'event', event: { type: 'participant-updated', participant: { ...sam, micOn: false } } });
    s = ev(s, { type: 'event', event: { type: 'active-speaker', participantId: 'me' } });
    s = ev(s, {
      type: 'event',
      event: { type: 'connection', connection: { state: 'reconnecting', quality: 'poor', latencyMs: 400, packetLossPct: 9 } },
    });
    expect(s.participants[1].micOn).toBe(false);
    expect(s.activeSpeakerId).toBe('me');
    expect(s.connection.state).toBe('reconnecting');
  });
});
