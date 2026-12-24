// Network helpers shared by the tests. Not part of the build.
import http from 'node:http';
import net from 'node:net';

export type ConnectResult =
  | { kind: 'connected' }
  | { kind: 'refused' }
  | { kind: 'unreachable'; reason: string };

/** Tries a TCP connection and reports what happened, without throwing. */
export function tryConnect(host: string, port: number, timeoutMs = 5000): Promise<ConnectResult> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const finish = (result: ConnectResult) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ kind: 'unreachable', reason: `no answer within ${timeoutMs} ms` }),
      timeoutMs,
    );
    socket.once('connect', () => finish({ kind: 'connected' }));
    socket.once('error', (error: NodeJS.ErrnoException) =>
      finish(
        error.code === 'ECONNREFUSED'
          ? { kind: 'refused' }
          : { kind: 'unreachable', reason: error.code ?? error.message },
      ),
    );
  });
}

/** A port that was free a moment ago, for tests that need a real port number before start. */
export async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Occupies a port on 127.0.0.1 with a plain TCP server. */
export async function occupyPort(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = net.createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export interface Response {
  status: number;
  contentType: string | undefined;
  body: string;
}

/**
 * Sends a real HTTP request. The raw path is written to the wire as given (no normalising),
 * so paths such as `/api//host/health` or `/api/%68ost/health` reach the server unchanged.
 */
export function request(
  port: number,
  method: string,
  rawPath: string,
  agent?: http.Agent,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: rawPath, agent: agent ?? false },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, contentType: res.headers['content-type'], body }),
        );
      },
    );
    req.on('error', reject);
    if (method === 'POST') req.setHeader('content-type', 'application/json');
    req.end(method === 'POST' ? '{}' : undefined);
  });
}

export interface SendOptions {
  method: string;
  path: string;
  /** Written as given. Omit to send no body. */
  body?: string | Buffer;
  /** The `Content-Type` header; omitted when undefined. */
  contentType?: string;
  /** Other headers, sent as given (`host` replaces the one Node would send). */
  headers?: Record<string, string>;
}

export interface FullResponse extends Response {
  headers: http.IncomingHttpHeaders;
}

/**
 * Like `request`, with any body and content type. Resolves with the response even if the
 * server answers before reading the whole body (as it does for a body over the size limit).
 */
export function send(port: number, options: SendOptions): Promise<FullResponse> {
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = http.request(
      { host: '127.0.0.1', port, method: options.method, path: options.path, agent: false },
      (res) => {
        answered = true;
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            contentType: res.headers['content-type'],
            headers: res.headers,
            body,
          }),
        );
        res.on('error', reject);
      },
    );
    req.on('error', (error) => {
      if (!answered) reject(error);
    });
    if (options.contentType !== undefined) req.setHeader('content-type', options.contentType);
    for (const [name, value] of Object.entries(options.headers ?? {})) req.setHeader(name, value);
    req.end(options.body);
  });
}

/**
 * Writes raw bytes to a new connection and returns everything the server sends back until
 * it closes the connection (or `timeoutMs` passes). For requests Node's HTTP parser refuses.
 */
export function rawExchange(port: number, data: string, timeoutMs = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let received = '';
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(received);
    }, timeoutMs);
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => (received += chunk));
    socket.on('close', () => {
      clearTimeout(timer);
      resolve(received);
    });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      // The server may close right after answering; what arrived is still the answer.
      if (received === '' && error.code !== 'ECONNRESET' && error.code !== 'EPIPE') {
        clearTimeout(timer);
        reject(error);
      }
    });
    socket.on('connect', () => socket.write(data));
  });
}

/** Splits a raw HTTP/1.1 response into its status, headers (lower-case names) and body. */
export function parseRawResponse(raw: string): { status: number; headers: Record<string, string>; body: string } {
  const end = raw.indexOf('\r\n\r\n');
  const [statusLine, ...headerLines] = raw.slice(0, end).split('\r\n');
  const headers: Record<string, string> = {};
  for (const line of headerLines) {
    const colon = line.indexOf(':');
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return { status: Number(statusLine.split(' ')[1]), headers, body: raw.slice(end + 4) };
}
