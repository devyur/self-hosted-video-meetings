export type ServiceErrorCode =
  | 'not_found'
  | 'room_full'
  | 'wrong_password'
  | 'server_unavailable'
  | 'not_in_room'
  | 'invalid_input'
  | 'file_too_large'
  | 'room_storage_full'
  | 'total_storage_full';

const DEFAULT_MESSAGES: Record<ServiceErrorCode, string> = {
  not_found: 'This room does not exist or its link has expired.',
  room_full: 'This room is full.',
  wrong_password: "That password doesn't match.",
  server_unavailable: "The host's server is not reachable right now.",
  not_in_room: 'You are no longer in this room.',
  invalid_input: 'Some of the details are not valid.',
  file_too_large: 'This file is larger than the allowed size.',
  room_storage_full: "This room's storage is full.",
  total_storage_full: "The host's storage is full.",
};

/** The only error type the services layer throws. The UI switches on `code`. */
export class ServiceError extends Error {
  readonly code: ServiceErrorCode;

  constructor(code: ServiceErrorCode, message?: string) {
    super(message ?? DEFAULT_MESSAGES[code]);
    this.name = 'ServiceError';
    this.code = code;
  }
}

export function isServiceError(error: unknown, code?: ServiceErrorCode): error is ServiceError {
  return error instanceof ServiceError && (code === undefined || error.code === code);
}
