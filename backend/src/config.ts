import path from 'node:path';

/** What the server needs to start. Port 0 (any free port) is allowed here, for tests. */
export interface ServerConfig {
  participantPort: number;
  hostPort: number;
  dataDir: string;
}

/** Everything `loadConfig` reads, passed in so it can be tested as a pure function. */
export interface ConfigSource {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  homedir: string;
  cwd: string;
}

export const PARTICIPANT_PORT_VAR = 'MEETINGS_PARTICIPANT_PORT';
export const HOST_PORT_VAR = 'MEETINGS_HOST_PORT';
export const DATA_DIR_VAR = 'MEETINGS_DATA_DIR';

export const DEFAULT_PARTICIPANT_PORT = 8443;
export const DEFAULT_HOST_PORT = 8444;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Reads the configuration from environment variables. There is no config file and no other
 * source. The bind address isn't configurable: it is fixed to 127.0.0.1 in `server.ts`.
 */
export function loadConfig(source: ConfigSource): ServerConfig {
  const participantPort = readPort(source.env, PARTICIPANT_PORT_VAR, DEFAULT_PARTICIPANT_PORT);
  const hostPort = readPort(source.env, HOST_PORT_VAR, DEFAULT_HOST_PORT);
  if (participantPort === hostPort) {
    throw new ConfigError(
      `${PARTICIPANT_PORT_VAR} and ${HOST_PORT_VAR} must differ, but both are ${participantPort}.`,
    );
  }
  return { participantPort, hostPort, dataDir: readDataDir(source) };
}

/** An empty value counts as unset. */
function readVar(env: ConfigSource['env'], name: string): string | undefined {
  const value = env[name];
  return value === undefined || value === '' ? undefined : value;
}

function readPort(env: ConfigSource['env'], name: string, fallback: number): number {
  const raw = readVar(env, name);
  if (raw === undefined) return fallback;
  // Digits only: no signs, spaces, decimals or exponents, which Number() would accept.
  const port = /^[0-9]+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(
      `${name} must be a whole number from 1 to 65535, but it is "${raw}".`,
    );
  }
  return port;
}

function readDataDir(source: ConfigSource): string {
  // Use the path rules of the target platform, so tests on any machine get the same result.
  const p = source.platform === 'win32' ? path.win32 : path.posix;
  const configured = readVar(source.env, DATA_DIR_VAR);
  if (configured !== undefined) return p.resolve(source.cwd, configured);
  if (source.platform === 'win32') {
    const localAppData = readVar(source.env, 'LOCALAPPDATA');
    const base = localAppData ?? p.join(source.homedir, 'AppData', 'Local');
    return p.resolve(source.cwd, base, 'VideoMeetings');
  }
  return p.resolve(source.cwd, source.homedir, '.local', 'share', 'video-meetings');
}
