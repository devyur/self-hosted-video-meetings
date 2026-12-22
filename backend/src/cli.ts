import { ConfigError, loadConfig, type ConfigSource } from './config.js';
import { startServer, StartError, startupLines, type RunningServer } from './server.js';

export const STOP_TIMEOUT_MS = 5000;

export interface CliDeps {
  source: ConfigSource;
  log: (line: string) => void;
  error: (line: string) => void;
  /** Ends the process at once (used by the signal handlers). */
  exit: (code: number) => void;
  onSignal: (signal: NodeJS.Signals, handler: (signal: NodeJS.Signals) => void) => void;
  start?: (config: Parameters<typeof startServer>[0]) => Promise<RunningServer>;
}

/**
 * Loads the configuration, starts the server and installs the Ctrl+C / SIGTERM handlers.
 * Returns an exit code if starting failed (nothing is listening then), or undefined while
 * the server runs.
 */
export async function runCli(deps: CliDeps): Promise<number | undefined> {
  let server: RunningServer;
  try {
    const config = loadConfig(deps.source);
    server = await (deps.start ?? startServer)(config);
  } catch (error) {
    if (error instanceof ConfigError || error instanceof StartError) {
      deps.error(error.message);
    } else {
      deps.error(`The server couldn't start: ${String(error)}`);
    }
    return 1;
  }

  for (const line of startupLines(server)) deps.log(line);

  const shutdown = createShutdownHandler({
    stop: server.stop,
    log: deps.log,
    error: deps.error,
    exit: deps.exit,
    timeoutMs: STOP_TIMEOUT_MS,
  });
  deps.onSignal('SIGINT', shutdown);
  deps.onSignal('SIGTERM', shutdown);
  return undefined;
}

export interface ShutdownOptions {
  stop: () => Promise<void>;
  log: (line: string) => void;
  error: (line: string) => void;
  exit: (code: number) => void;
  timeoutMs: number;
}

/**
 * The SIGINT and SIGTERM handler. The first signal stops the server and exits with 0, or
 * with 1 if stopping fails or takes longer than `timeoutMs`. A second signal while stopping
 * exits at once with 1.
 */
export function createShutdownHandler(options: ShutdownOptions): (signal: NodeJS.Signals) => void {
  let stopping = false;
  return () => {
    if (stopping) {
      options.error('Second stop request: exiting without waiting for the server to stop.');
      options.exit(1);
      return;
    }
    stopping = true;
    options.log('Stopping the server...');
    const timer = setTimeout(() => {
      options.error(
        `The server didn't stop within ${options.timeoutMs / 1000} seconds; exiting anyway.`,
      );
      options.exit(1);
    }, options.timeoutMs);
    options.stop().then(
      () => {
        clearTimeout(timer);
        options.log('Server stopped');
        options.exit(0);
      },
      (error: unknown) => {
        clearTimeout(timer);
        options.error(`The server didn't stop cleanly: ${String(error)}`);
        options.exit(1);
      },
    );
  };
}
