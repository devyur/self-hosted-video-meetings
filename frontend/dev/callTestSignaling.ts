import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

/**
 * Dev-only message relay for the /calltest/ page: lets two browsers exchange the WebRTC
 * offer, answer and network candidates through the Vite dev server. Plain HTTP with long
 * polling, so it passes through `tailscale serve` without any WebSocket setup.
 *
 *   POST /__calltest/send   body: {"from","to?","type","data?"}   -> 204
 *   GET  /__calltest/poll?me=<id>&since=<seq>                      -> {"seq", "messages": [...]}
 *        since=-1 returns the current position at once, so a new page skips old messages.
 *
 * Not part of the app. Never runs in a production build (`apply: 'serve'`).
 */

interface SignalMessage {
  seq: number;
  from: string;
  to?: string;
  type: string;
  data?: unknown;
}

const MAX_BODY = 64 * 1024;
const KEEP = 500;
const POLL_MS = 15_000;

export function callTestSignaling(): Plugin {
  const messages: SignalMessage[] = [];
  let seq = 0;
  const waiters = new Set<() => void>();

  const pending = (me: string, since: number) =>
    messages.filter((m) => m.seq > since && m.from !== me && (m.to === undefined || m.to === me));

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(body));
  };

  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          reject(new Error('too large'));
          req.destroy();
        } else chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });

  return {
    name: 'call-test-signaling',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__calltest', (req, res) => {
        const url = new URL(req.url ?? '/', 'http://local');

        if (req.method === 'POST' && url.pathname === '/send') {
          readBody(req)
            .then((text) => {
              const body = JSON.parse(text) as Partial<SignalMessage>;
              if (typeof body.from !== 'string' || typeof body.type !== 'string') return json(res, 400, { error: 'from and type are required' });
              seq += 1;
              messages.push({ seq, from: body.from, to: typeof body.to === 'string' ? body.to : undefined, type: body.type, data: body.data });
              if (messages.length > KEEP) messages.splice(0, messages.length - KEEP);
              waiters.forEach((wake) => wake());
              res.statusCode = 204;
              res.end();
            })
            .catch(() => json(res, 400, { error: 'bad request' }));
          return;
        }

        if (req.method === 'GET' && url.pathname === '/poll') {
          const me = url.searchParams.get('me') ?? '';
          const since = Number(url.searchParams.get('since') ?? '-1');
          if (!me) return json(res, 400, { error: 'me is required' });
          if (since < 0) return json(res, 200, { seq, messages: [] });

          const ready = pending(me, since);
          if (ready.length) return json(res, 200, { seq, messages: ready });

          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            waiters.delete(wake);
            clearTimeout(timer);
            json(res, 200, { seq, messages: pending(me, since) });
          };
          const wake = () => {
            if (pending(me, since).length) finish();
          };
          const timer = setTimeout(finish, POLL_MS);
          waiters.add(wake);
          req.on('close', () => {
            done = true;
            waiters.delete(wake);
            clearTimeout(timer);
          });
          return;
        }

        json(res, 404, { error: 'not found' });
      });
    },
  };
}
