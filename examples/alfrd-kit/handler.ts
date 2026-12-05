import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { type IncomingMessage, type ServerResponse } from 'node:http';
import { ApiError, type Client, type Fetch } from '../../src/payments/client.ts';
import { formatUnits, record } from '../../src/payments/values.ts';
import { balance, type Wallet } from '../../src/payments/wallets.ts';
import { hint } from '../../tools/cli/hints.ts';
import { createReceiptStore, type ReceiptStore } from '../../integrations/pay-sh/seller.ts';
import { buildEvidence, createEvidenceStore, type EvidenceStore } from './evidence.ts';
import { createIntentStore, type IntentStore } from './intents.ts';
import { createOperations, OperationError } from './operations.ts';
import { checkReadiness, type Setup } from './readiness.ts';
import type { DevReloader } from './dev-reload.ts';

export interface WebDeps {
  client?: Client;
  wallet?: Wallet;
  setup?: Setup;
  projectId?: string | undefined;
  intents?: IntentStore;
  evidence?: EvidenceStore;
  sellerReceipts?: ReceiptStore;
  publicDir: URL;
  devReload?: DevReloader;
  fetcher?: Fetch;
  now?: () => number;
  newToken?: () => string;
}
const APPROVAL_MS = 5 * 60_000;
const MAX_BODY = 8192;
// The copyable template is served here so its live mode is same-origin with the API.
const TEMPLATE_DIR = '../../../templates/';
const TEMPLATE_FILES = [
  ...['payouts', 'invoices', 'agentic'].flatMap((track) =>
    ['index.html', 'app.js', 'styles.css', track + '.js'].map((file) => track + '/' + file),
  ),
  'shared/kit.js',
  'shared/workflow.js',
  'shared/base.css',
];
const PAGE_FILES = new Map<string, [file: string, type: string]>([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/guide/', ['guide/index.html', 'text/html; charset=utf-8']],
  ['/guide/page.js', ['guide/page.js', 'text/javascript; charset=utf-8']],
  ['/sdp/', ['sdp/index.html', 'text/html; charset=utf-8']],
  ['/pay-sh/', ['pay-sh/index.html', 'text/html; charset=utf-8']],
  ['/guide/build/', ['guide/build/index.html', 'text/html; charset=utf-8']],
  ['/guide/quickstart/', ['guide/quickstart/index.html', 'text/html; charset=utf-8']],
  ['/guide/submissions/', ['guide/submissions/index.html', 'text/html; charset=utf-8']],
  ['/lib.js', ['lib.js', 'text/javascript; charset=utf-8']],
  ['/code-view.js', ['code-view.js', 'text/javascript; charset=utf-8']],
  ['/code/excerpts.json', ['code/excerpts.json', 'application/json; charset=utf-8']],
  ...TEMPLATE_FILES.map(
    (file) =>
      [
        file.endsWith('/index.html')
          ? `/template/${file.slice(0, -'index.html'.length)}`
          : `/template/${file}`,
        [
          `${TEMPLATE_DIR}${file}`,
          file.endsWith('.html')
            ? 'text/html; charset=utf-8'
            : file.endsWith('.css')
              ? 'text/css; charset=utf-8'
              : 'text/javascript; charset=utf-8',
        ],
      ] as [string, [string, string]],
  ),
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/nav.js', ['nav.js', 'text/javascript; charset=utf-8']],
  [
    '/examples/approval-workspace/',
    ['examples/approval-workspace/index.html', 'text/html; charset=utf-8'],
  ],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/assets/approval-gates.jpg', ['assets/approval-gates.jpg', 'image/jpeg']],
  ['/assets/sdp-landing.png', ['assets/sdp-landing.png', 'image/png']],
  ['/assets/sdp-sign-in.png', ['assets/sdp-sign-in.png', 'image/png']],
  ['/assets/sdp-workspace.png', ['assets/sdp-workspace.png', 'image/png']],
  ['/assets/sdp-api-keys.png', ['assets/sdp-api-keys.png', 'image/png']],
  ['/assets/sdp-faucet.png', ['assets/sdp-faucet.png', 'image/png']],
]);
const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// A browser can reach this server from any page the operator opens, so every request must
// prove it came from this server's own page.
function guard(req: IncomingMessage): void {
  const host = req.headers.host;
  const port = req.socket.localPort;
  if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`)
    throw new HttpError(403, 'Unexpected host');
  if (req.method !== 'GET' && req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  if (req.method === 'POST') {
    if (req.headers.origin !== `http://${host}`) throw new HttpError(403, 'Unexpected origin');
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') throw new HttpError(403, 'Unexpected origin');
    if (req.headers['content-type']?.split(';')[0]?.trim() !== 'application/json')
      throw new HttpError(415, 'Send JSON');
  }
}
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  try {
    return record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    throw new HttpError(400, 'Send a JSON object');
  }
}
function json(res: ServerResponse, status: number, body: unknown): void {
  const bytes = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': bytes.length,
  });
  res.end(bytes);
}
function fail(res: ServerResponse, e: unknown): void {
  if (e instanceof HttpError || e instanceof OperationError)
    return json(res, e.status, { error: e.message });
  if (e instanceof ApiError)
    return json(res, 502, {
      error: e.message,
      advice: hint(e),
      outcomeUnknown: e.outcomeUnknown,
    });
  json(res, 400, { error: e instanceof Error ? e.message : 'Unexpected error' });
}

export function createHandler(deps: WebDeps) {
  const sdp = () => {
    if (!deps.client || !deps.wallet)
      throw new HttpError(503, 'Payments are not configured. Run "npm run setup -- check".');
    return { client: deps.client, wallet: deps.wallet };
  };
  const now = deps.now ?? Date.now;
  const newToken = deps.newToken ?? (() => randomBytes(24).toString('hex'));
  const store = deps.intents ?? createIntentStore('runs');
  const evidenceStore = deps.evidence ?? createEvidenceStore('runs');
  const sellerReceipts = deps.sellerReceipts ?? createReceiptStore('runs');
  const stamp = () => new Date(now()).toISOString();

  const operations = createOperations({
    sdp,
    projectId: deps.projectId,
    store,
    now,
    newToken,
    approvalMs: APPROVAL_MS,
    fetcher: deps.fetcher,
  });

  async function state() {
    const { client, wallet } = sdp();
    const [available, transfers] = await Promise.all([
      balance(client, wallet),
      operations.transfers(15),
    ]);
    return {
      network: 'devnet',
      wallet: { address: wallet.address, usdc: formatUnits(available) },
      operations: transfers,
    };
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    guard(req);
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (deps.devReload?.handle(req, res, path)) return;
    const page = PAGE_FILES.get(path);
    if (req.method === 'GET' && page) {
      let bytes = await readFile(new URL(page[0], deps.publicDir));
      if (deps.devReload && page[1].startsWith('text/html')) bytes = deps.devReload.inject(bytes);
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': page[1],
        'Content-Length': bytes.length,
      });
      res.end(bytes);
      return;
    }
    if (req.method === 'GET' && path === '/api/readiness')
      return json(
        res,
        200,
        await checkReadiness(
          deps.client,
          deps.setup ?? {
            hasApiKey: deps.client !== undefined,
            hasProjectId: false,
            walletId: deps.wallet?.custodyId ?? null,
          },
        ),
      );
    if (req.method === 'POST' && path === '/api/evidence/import') {
      const entry = await evidenceStore.add(await readBody(req)).catch((e: unknown) => {
        throw new HttpError(400, e instanceof Error ? e.message : 'Invalid evidence');
      });
      return json(res, 200, { imported: entry });
    }
    if (req.method === 'GET' && path === '/api/seller-receipts')
      return json(res, 200, { receipts: await sellerReceipts.list() });
    if (req.method === 'GET' && path === '/api/imported-evidence')
      return json(res, 200, { imported: await evidenceStore.list() });
    if (path.startsWith('/api/')) sdp();
    if (req.method === 'GET' && path === '/api/state') return json(res, 200, await state());
    const opsGet =
      /^\/api\/(transfers|payouts|invoices|subscriptions)\/([A-Za-z0-9_-]{1,100})$/.exec(path);
    if (req.method === 'GET' && opsGet) {
      const kind = {
        transfers: 'transfer',
        payouts: 'payout',
        invoices: 'invoice',
        subscriptions: 'subscription',
      } as const;
      return json(
        res,
        200,
        await operations.status(kind[opsGet[1] as keyof typeof kind], opsGet[2] ?? ''),
      );
    }
    const opsPreview =
      /^\/api\/(transfers|payouts|invoices|subscriptions|subscription-actions)\/preview$/.exec(
        path,
      );
    if (req.method === 'POST' && opsPreview) {
      const kind = {
        transfers: 'transfer',
        payouts: 'payout',
        invoices: 'invoice',
        subscriptions: 'subscription',
        'subscription-actions': 'action',
      } as const;
      return json(
        res,
        200,
        await operations.preview(kind[opsPreview[1] as keyof typeof kind], await readBody(req)),
      );
    }
    if (req.method === 'POST' && path === '/api/ops/execute')
      return json(res, 200, await operations.execute(await readBody(req)));
    if (req.method === 'GET' && path === '/api/intents')
      return json(res, 200, { intents: await operations.intents() });
    if (req.method === 'GET' && path === '/api/evidence')
      return json(
        res,
        200,
        buildEvidence({
          walletAddress: sdp().wallet.address,
          intents: await store.list(100),
          imported: await evidenceStore.list(),
          generatedAt: stamp(),
        }),
      );
    throw new HttpError(404, 'Not found');
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      await route(req, res);
    } catch (e) {
      res.setHeader('Connection', 'close');
      fail(res, e);
    }
  };
}
