import { watch, type FSWatcher } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';

const EVENTS_PATH = '/__dev/events';
const SCRIPT_PATH = '/__dev/reload.js';
const SCRIPT_TAG = `<script src="${SCRIPT_PATH}"></script>`;
const DEBOUNCE_MS = 80;

// Reconnecting after a server restart (node --watch) also reloads the tab.
const CLIENT_SCRIPT = `let seen = false;
function connect() {
  const events = new EventSource('${EVENTS_PATH}');
  events.addEventListener('open', () => {
    if (seen) location.reload();
    seen = true;
  });
  events.addEventListener('reload', () => location.reload());
  events.addEventListener('error', () => {
    events.close();
    setTimeout(connect, 500);
  });
}
connect();
`;

export interface DevReloader {
  handle(req: IncomingMessage, res: ServerResponse, path: string): boolean;
  inject(html: Uint8Array): Buffer<ArrayBuffer>;
  close(): void;
}

// Development only: never constructed by the normal launchers, so students never serve it.
export function createDevReloader(dirs: readonly URL[]): DevReloader {
  const clients = new Set<ServerResponse>();
  const watchers: FSWatcher[] = [];
  let timer: NodeJS.Timeout | undefined;
  const notify = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      for (const client of clients) client.write('event: reload\ndata: now\n\n');
    }, DEBOUNCE_MS);
  };
  for (const dir of dirs) {
    const watcher = watch(fileURLToPath(dir), { recursive: true }, notify);
    watcher.on('error', () => undefined);
    watchers.push(watcher);
  }
  return {
    handle(req, res, path) {
      if (req.method !== 'GET') return false;
      const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (path === SCRIPT_PATH) {
        res.writeHead(200, { ...headers, 'Content-Type': 'text/javascript; charset=utf-8' });
        res.end(CLIENT_SCRIPT);
        return true;
      }
      if (path !== EVENTS_PATH) return false;
      res.writeHead(200, {
        ...headers,
        'Content-Type': 'text/event-stream',
        Connection: 'keep-alive',
      });
      res.write('retry: 500\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return true;
    },
    inject(html) {
      const text = Buffer.from(html).toString('utf8');
      const at = text.lastIndexOf('</body>');
      return Buffer.from(
        at === -1 ? text + SCRIPT_TAG : text.slice(0, at) + SCRIPT_TAG + text.slice(at),
      );
    },
    close() {
      clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
      for (const client of clients) client.end();
      clients.clear();
    },
  };
}
