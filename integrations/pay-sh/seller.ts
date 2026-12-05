import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  installedVersion,
  refuseOverrides,
  TESTED_PAY_VERSION,
  type AgenticCommand,
} from './agentic.ts';

export const UPSTREAM_HOST = '127.0.0.1';
export const UPSTREAM_PORT = 4020;
export const GATEWAY_ADDRESS = '127.0.0.1:1402';
export const PRODUCT_PATH = '/v1/market-brief';
export const PRODUCT_PRICE_USD = '0.01';

const SPEC = fileURLToPath(new URL('./paywall.yml', import.meta.url));
const MAX_RECEIPTS = 50;
const MAX_HEADER = 200;

export const SELLER_PROVENANCE =
  'Seen by the sample seller after the pay.sh sandbox gateway forwarded the request; not checked on-chain';

export interface SellerReceipt {
  id: string;
  observedAt: string;
  method: string;
  path: string;
  priceUsd: string;
  forwarded: Record<string, string>;
  verified: false;
  provenance: string;
}

export interface ReceiptStore {
  list(): Promise<SellerReceipt[]>;
  add(receipt: SellerReceipt): Promise<void>;
}

// Payment details the gateway may pass on. Credentials never belong in a receipt.
const PAYMENT_HEADER = /^(x-)?(pay|payment|payer|solana|x402)/i;
const CREDENTIAL_HEADER = /^(authorization|cookie|proxy-authorization)$/i;

export function forwardedPaymentHeaders(
  headers: IncomingMessage['headers'],
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!PAYMENT_HEADER.test(name) || CREDENTIAL_HEADER.test(name)) continue;
    if (Object.keys(kept).length >= 8) break;
    kept[name] = (Array.isArray(value) ? value.join(',') : (value ?? '')).slice(0, MAX_HEADER);
  }
  return kept;
}

export function createReceiptStore(dir: string): ReceiptStore {
  const path = join(dir, 'seller-receipts.json');
  let queue: Promise<unknown> = Promise.resolve();
  const read = async (): Promise<SellerReceipt[]> => {
    try {
      const data: unknown = JSON.parse(await readFile(path, 'utf8'));
      return Array.isArray(data) ? (data as SellerReceipt[]) : [];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  };
  return {
    list: read,
    add(receipt) {
      const next = queue.then(async () => {
        const all = [receipt, ...(await read())].slice(0, MAX_RECEIPTS);
        const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
        await mkdir(dir, { recursive: true });
        await writeFile(temporary, `${JSON.stringify(all, null, 2)}\n`);
        await rename(temporary, path);
      });
      queue = next.catch(() => undefined);
      return next;
    },
  };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

// The gateway answers unpaid requests with HTTP 402 and forwards only after payment is verified,
// so a request that reaches the product route is the seller's record of one paid purchase.
// A random prefix, known only to the gateway spec written for this run, means a request that
// skips the gateway is not recorded. It stops casual forgery, not a user who can read the spec.
export function createUpstream(deps: {
  store: ReceiptStore;
  now?: () => number;
  secret?: string;
}): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const now = deps.now ?? Date.now;
  const prefix = deps.secret ? `/${deps.secret}` : '';
  return async (req, res) => {
    const full = new URL(req.url ?? '/', 'http://upstream').pathname;
    if (prefix && full !== prefix && !full.startsWith(`${prefix}/`))
      return send(res, 404, { error: 'Not found' });
    const path = full.slice(prefix.length) || '/';
    if (req.method === 'GET' && path === '/v1/health') return send(res, 200, { status: 'ok' });
    if (req.method === 'GET' && path === PRODUCT_PATH) {
      const observedAt = new Date(now()).toISOString();
      await deps.store.add({
        id: randomBytes(8).toString('hex'),
        observedAt,
        method: 'GET',
        path: PRODUCT_PATH,
        priceUsd: PRODUCT_PRICE_USD,
        forwarded: forwardedPaymentHeaders(req.headers),
        verified: false,
        provenance: SELLER_PROVENANCE,
      });
      return send(res, 200, {
        sample: true,
        generatedAt: observedAt,
        brief: [
          'Sample text for the hackathon; it is not market data.',
          'Stablecoin transfers settle in seconds on Solana.',
          'Agents can pay per request instead of holding a subscription.',
        ],
      });
    }
    return send(res, 404, { error: 'Not found' });
  };
}

export function createSellerCommand(env: NodeJS.ProcessEnv, spec: string = SPEC): AgenticCommand {
  refuseOverrides(env);
  return {
    file: 'pay',
    args: ['--sandbox', 'server', 'start', spec, '--bind', GATEWAY_ADDRESS],
    env: { ...env },
  };
}

export interface SellerRuntime {
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export interface SellerDependencies {
  readVersion(command: AgenticCommand, cwd: string): string;
  startUpstream(handler: ReturnType<typeof createUpstream>): Promise<Server>;
  writeSpec(secret: string): Promise<{ path: string; remove(): Promise<void> }>;
  runGateway(command: AgenticCommand, cwd: string): Promise<number>;
  write(message: string): void;
}

export function describeListenError(error: NodeJS.ErrnoException): Error {
  return error.code === 'EADDRINUSE'
    ? new Error(
        `Port ${UPSTREAM_PORT} is already in use. Stop the other npm run seller, or whatever is using it, and try again.`,
      )
    : error;
}

export function listen(handler: ReturnType<typeof createUpstream>): Promise<Server> {
  return new Promise((resolveServer, reject) => {
    const server = createServer((req, res) => {
      handler(req, res).catch(() => send(res, 500, { error: 'Seller error' }));
    });
    server.once('error', (error) => reject(describeListenError(error)));
    server.listen(UPSTREAM_PORT, UPSTREAM_HOST, () => resolveServer(server));
  });
}

function runPay(command: AgenticCommand, cwd: string): Promise<number> {
  return new Promise((resolveExit, reject) => {
    const child = spawn(command.file, command.args, {
      cwd,
      env: command.env,
      shell: false,
      stdio: 'inherit',
      windowsHide: true,
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (signal) resolveExit(0);
      else resolveExit(code ?? 1);
    });
  });
}

export async function writePrivateSpec(secret: string) {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-seller-'));
  const path = join(dir, 'paywall.yml');
  const base = await readFile(SPEC, 'utf8');
  const url = `http://${UPSTREAM_HOST}:${UPSTREAM_PORT}`;
  if (!base.includes(url)) throw new Error('paywall.yml does not point at the local upstream');
  await writeFile(path, base.replace(url, `${url}/${secret}`), { mode: 0o600 });
  return { path, remove: () => rm(dir, { recursive: true, force: true }) };
}

const DEFAULTS: SellerDependencies = {
  readVersion: installedVersion,
  startUpstream: listen,
  writeSpec: writePrivateSpec,
  runGateway: runPay,
  write: console.log,
};

export async function runSeller(
  runtime: SellerRuntime,
  store: ReceiptStore,
  dependencies: SellerDependencies = DEFAULTS,
): Promise<void> {
  const probe = createSellerCommand(runtime.env);
  const version = dependencies.readVersion(probe, runtime.cwd);
  if (version !== TESTED_PAY_VERSION)
    throw new Error(`Expected pay ${TESTED_PAY_VERSION}, found ${version}.`);

  const secret = randomBytes(16).toString('hex');
  const spec = await dependencies.writeSpec(secret);
  let upstream: Server | undefined;
  try {
    upstream = await dependencies.startUpstream(createUpstream({ store, secret }));
    dependencies.write(
      `Sample seller: GET http://${GATEWAY_ADDRESS}${PRODUCT_PATH} costs $${PRODUCT_PRICE_USD}.`,
    );
    dependencies.write(
      'The pay.sh gateway can take about 30 seconds to start. Wait for it before buying.',
    );
    dependencies.write(
      'Paid requests are recorded in runs/seller-receipts.json. Stop with Ctrl+C.',
    );
    const code = await dependencies.runGateway(
      createSellerCommand(runtime.env, spec.path),
      runtime.cwd,
    );
    if (code !== 0) throw new Error(`pay exited with code ${code}`);
  } finally {
    upstream?.close();
    await spec.remove();
  }
}

function isMain(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && resolve(entry) === resolve(fileURLToPath(import.meta.url));
}

if (isMain())
  await runSeller({ cwd: process.cwd(), env: process.env }, createReceiptStore('runs')).catch(
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : 'Sample seller failed.');
      process.exitCode = 1;
    },
  );
