import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvidenceStore } from '../../examples/alfrd-kit/evidence.ts';
import { createHandler, type WebDeps } from '../../examples/alfrd-kit/handler.ts';
import { createIntentStore } from '../../examples/alfrd-kit/intents.ts';
import { fake } from './fake-sdp.ts';
import { wallet } from './fixtures.ts';

export interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json: () => any;
}

// The real handler behind a real socket, talking to an in-memory SDP. This is the same path a
// browser takes, with no network and no funds. Pass `client: undefined` for an unconfigured server.
export async function startApp(
  overrides: { [K in keyof WebDeps]?: WebDeps[K] | undefined } = {},
  usdc?: string,
) {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-app-'));
  const sdp = fake(usdc === undefined ? {} : { usdc });
  const intents = createIntentStore(dir);
  let tokens = 0;
  const handler = createHandler({
    client: sdp.client,
    wallet,
    projectId: 'proj_1',
    setup: { hasApiKey: true, hasProjectId: true, walletId: 'cwlt_1' },
    intents,
    evidence: createEvidenceStore(dir),
    publicDir: new URL('../../examples/alfrd-kit/public/', import.meta.url),
    newToken: () => `token-${++tokens}`,
    fetcher: async () => new Response(JSON.stringify({ id: 1, result: null })),
    ...(overrides as Partial<WebDeps>),
  });
  const server: Server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const call = (
    method: string,
    path: string,
    options: { headers?: Record<string, string>; body?: string | object } = {},
  ) =>
    new Promise<Reply>((resolve, reject) => {
      const payload =
        options.body === undefined
          ? undefined
          : typeof options.body === 'string'
            ? options.body
            : JSON.stringify(options.body);
      const req = request(
        { host: '127.0.0.1', port, method, path, headers: options.headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              text,
              json: () => JSON.parse(text),
            });
          });
        },
      );
      req.on('error', reject);
      req.end(payload);
    });
  const post = (path: string, body: object, headers: Record<string, string> = {}) =>
    call('POST', path, {
      body,
      headers: {
        Origin: `http://127.0.0.1:${port}`,
        'Content-Type': 'application/json',
        ...headers,
      },
    });
  return {
    dir,
    sdp,
    call,
    post,
    port,
    intents,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    },
  };
}
