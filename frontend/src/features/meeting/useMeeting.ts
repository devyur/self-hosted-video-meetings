import { useEffect, useReducer } from 'react';
import type { IconName } from '../../components/Icon';
import type {
  ChatMessage,
  ConnectionInfo,
  MeetingSession,
  Participant,
  RoomStorage,
  SessionEvent,
  SessionSnapshot,
  SharedFile,
} from '../../services';

export const NOTICE_MS = 5000;

export interface Notice {
  id: number;
  kind: 'join' | 'leave' | 'chat' | 'file';
  icon: IconName;
  text: string;
}

export interface MeetingState {
  participants: Participant[];
  activeSpeakerId: string | null;
  messages: ChatMessage[];
  files: SharedFile[];
  storage: RoomStorage;
  connection: ConnectionInfo;
  notices: Notice[];
  nextNoticeId: number;
}

type Action =
  | { type: 'event'; event: SessionEvent }
  | { type: 'dismiss'; id: number }
  | { type: 'dismiss-kind'; kind: Notice['kind'] };

export function initialMeetingState(snapshot: SessionSnapshot): MeetingState {
  return {
    participants: snapshot.participants,
    activeSpeakerId: snapshot.activeSpeakerId,
    messages: snapshot.messages,
    files: snapshot.files,
    storage: snapshot.storage,
    connection: snapshot.connection,
    notices: [],
    nextNoticeId: 1,
  };
}

function withNotice(state: MeetingState, notice: Omit<Notice, 'id'>): MeetingState {
  // Keep the three most recent so the stage stays clear.
  const notices = [...state.notices, { ...notice, id: state.nextNoticeId }].slice(-3);
  return { ...state, notices, nextNoticeId: state.nextNoticeId + 1 };
}

/** Folds server events into meeting state and in-meeting notices. Pure, for testing. */
export function meetingReducer(state: MeetingState, action: Action): MeetingState {
  if (action.type === 'dismiss') {
    return { ...state, notices: state.notices.filter((n) => n.id !== action.id) };
  }
  if (action.type === 'dismiss-kind') {
    if (!state.notices.some((n) => n.kind === action.kind)) return state;
    return { ...state, notices: state.notices.filter((n) => n.kind !== action.kind) };
  }
  const event = action.event;
  const self = state.participants.find((p) => p.isSelf);
  switch (event.type) {
    case 'participant-joined': {
      if (state.participants.some((p) => p.id === event.participant.id)) return state;
      const next = { ...state, participants: [...state.participants, event.participant] };
      return event.participant.isSelf
        ? next
        : withNotice(next, { kind: 'join', icon: 'userPlus', text: `${event.participant.displayName} joined` });
    }
    case 'participant-left': {
      const leaving = state.participants.find((p) => p.id === event.participantId);
      if (!leaving) return state;
      const next: MeetingState = {
        ...state,
        participants: state.participants.filter((p) => p.id !== event.participantId),
        activeSpeakerId: state.activeSpeakerId === event.participantId ? null : state.activeSpeakerId,
      };
      return withNotice(next, { kind: 'leave', icon: 'leave', text: `${leaving.displayName} left` });
    }
    case 'participant-updated':
      return {
        ...state,
        participants: state.participants.map((p) => (p.id === event.participant.id ? event.participant : p)),
      };
    case 'active-speaker':
      return { ...state, activeSpeakerId: event.participantId };
    case 'chat-message': {
      if (state.messages.some((m) => m.id === event.message.id)) return state;
      const next = { ...state, messages: [...state.messages, event.message] };
      return event.message.participantId === self?.id
        ? next
        : withNotice(next, { kind: 'chat', icon: 'chat', text: `New message from ${event.message.senderName}` });
    }
    case 'file-uploaded': {
      if (state.files.some((f) => f.id === event.file.id)) return state;
      const next = { ...state, files: [event.file, ...state.files], storage: event.storage };
      return event.file.uploadedBy === self?.displayName
        ? next
        : withNotice(next, { kind: 'file', icon: 'file', text: `${event.file.uploadedBy} uploaded ${event.file.name}` });
    }
    case 'connection':
      return { ...state, connection: event.connection };
  }
}

/**
 * Live meeting state for one session. While the chat is on screen, chat notices are
 * dropped as they arrive, so they don't pop up later when the chat is closed.
 */
export function useMeeting(session: MeetingSession, { chatVisible = false } = {}): MeetingState {
  const [state, dispatch] = useReducer(meetingReducer, session.snapshot, initialMeetingState);

  useEffect(() => session.subscribe((event) => dispatch({ type: 'event', event })), [session]);

  const hasChatNotice = state.notices.some((n) => n.kind === 'chat');
  useEffect(() => {
    if (chatVisible && hasChatNotice) dispatch({ type: 'dismiss-kind', kind: 'chat' });
  }, [chatVisible, hasChatNotice]);

  const oldest = state.notices[0]?.id;
  useEffect(() => {
    if (oldest === undefined) return;
    const timer = setTimeout(() => dispatch({ type: 'dismiss', id: oldest }), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [oldest]);

  return state;
}
