// alfrd server: the kit's server (examples/alfrd-kit/server.ts) with /api/alfrd/ routes and the
// /template/alfrd/ screens in front, all on one origin for the kit's CSP.
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createClient } from '../src/payments/client.ts';
import { getWallet } from '../src/payments/wallets.ts';
import { id } from '../src/payments/values.ts';
import { run } from '../tools/cli/common.ts';
import { createHandler, type WebDeps } from '../examples/alfrd-kit/handler.ts';
import { createEvidenceStore } from '../examples/alfrd-kit/evidence.ts';
import { createIntentStore } from '../examples/alfrd-kit/intents.ts';
import { openBrowser } from '../examples/alfrd-kit/launch.ts';
import { createMockPay, MOCK_OUTCOMES, type MockOutcome } from './mock-pay.ts';
import { createKitPay } from './pay/index.ts';
import { ALFRD_PREFIX, createAlfrdRoutes } from './routes.ts';

const TEMPLATE_PATH = '/template/alfrd/';
const TEMPLATE_FILE = /^\/template\/alfrd\/([a-z0-9-]+\.(html|js|css|svg|png))?$/;
const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
};
// Same policy as the kit's pages (examples/alfrd-kit/handler.ts).
const PAGE_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

async function serveTemplate(path: string, res: ServerResponse): Promise<boolean> {
  const m = TEMPLATE_FILE.exec(path);
  if (!m) return false;
  const file = m[1] ?? 'index.html';
  let bytes: Buffer;
  try {
    bytes = await readFile(new URL(`../templates/alfrd/${file}`, import.meta.url));
  } catch {
    return false;
  }
  res.writeHead(200, {
    ...PAGE_HEADERS,
    'Content-Type': CONTENT_TYPES[m[2] ?? 'html']!,
    'Content-Length': bytes.length,
  });
  res.end(bytes);
  return true;
}

await run(async () => {
  const port = Number(process.env.WEB_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('Set WEB_PORT to a whole number from 1024 to 65535');
  const apiKey = process.env.SDP_API_KEY ?? '';
  const walletId = process.env.SDP_WALLET_ID ?? '';
  const setup = {
    hasApiKey: apiKey.trim() !== '',
    hasProjectId: (process.env.SDP_PROJECT_ID ?? '').trim() !== '',
    walletId: walletId.trim() === '' ? null : walletId.trim(),
  };
  const payments: Pick<WebDeps, 'client' | 'wallet'> = {};
  let setupNote = 'payments are disabled until SDP is configured';
  if (setup.hasApiKey) {
    try {
      const client = createClient(apiKey);
      const wallet = setup.walletId ? await getWallet(client, id(setup.walletId)) : undefined;
      Object.assign(payments, wallet ? { client, wallet } : { client });
      setupNote = wallet ? '' : 'select a wallet with SDP_WALLET_ID to enable payments';
    } catch {
      setupNote = 'SDP is configured but not ready; open /sdp/ for diagnostics';
    }
  }
  const runs = fileURLToPath(new URL('../runs/', import.meta.url));
  const projectId = (process.env.SDP_PROJECT_ID ?? '').trim() || undefined;
  // One intent store for the kit's pages and app/pay, so both see (and lock) the same references.
  const intents = createIntentStore(runs);
  const kit = createHandler({
    ...payments,
    setup,
    projectId,
    intents,
    evidence: createEvidenceStore(runs),
    publicDir: new URL('../examples/alfrd-kit/public/', import.meta.url),
  });

  const mockPay = process.env.ALFRD_PAY === 'mock';
  // Mock only: outcomes for successive pay calls, e.g. ALFRD_MOCK_EXECUTE=OUTCOME_UNKNOWN,accept
  // or ALFRD_MOCK_EXECUTE=RESERVE_FAILED (batch accepted, CIS reserve refused, then Retry CIS reserve).
  const mockExecute = (process.env.ALFRD_MOCK_EXECUTE ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  if (mockPay)
    for (const outcome of mockExecute)
      if (!MOCK_OUTCOMES.includes(outcome as MockOutcome))
        throw new Error(
          `ALFRD_MOCK_EXECUTE: unknown outcome ${outcome}. Use ${MOCK_OUTCOMES.join(', ')}.`,
        );
  const alfrd = createAlfrdRoutes({
    // Without SDP set up, every kit pay call answers NOT_CONFIGURED and sends nothing.
    pay: mockPay
      ? createMockPay({ execute: mockExecute as MockOutcome[] })
      : createKitPay({ ...payments, projectId, intents }),
    reserveWallet: (process.env.ALFRD_TAX_RESERVE_ADDRESS ?? '').trim(),
    mockPay,
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (path.startsWith(ALFRD_PREFIX)) return alfrd(req, res);
    // The same host check the kit applies to its own pages (DNS rebinding).
    const host = req.headers.host;
    const sameHost = host === `localhost:${port}` || host === `127.0.0.1:${port}`;
    if (req.method === 'GET' && sameHost && (await serveTemplate(path, res))) return;
    return kit(req, res);
  }

  const server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const startUrl = `http://localhost:${port}${TEMPLATE_PATH}`;
  if (mockPay) console.log('ALFRD_PAY=mock: payments are MOCK. Nothing is sent to SDP or Solana.');
  if (process.env.ALFRD_NO_BROWSER !== '1') openBrowser(startUrl);
  console.log(
    payments.wallet
      ? `Open ${startUrl} (devnet, wallet ${payments.wallet.address}). Stop with Ctrl+C.`
      : `Open ${startUrl} (${setupNote}). Stop with Ctrl+C.`,
  );
});
