import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TESTED_PAY_VERSION, type AgenticCommand } from '../../integrations/pay-sh/agentic.ts';
import {
  createReceiptStore,
  createSellerCommand,
  createUpstream,
  describeListenError,
  forwardedPaymentHeaders,
  PRODUCT_PATH,
  runSeller,
  UPSTREAM_HOST,
  UPSTREAM_PORT,
  type SellerDependencies,
} from '../../integrations/pay-sh/seller.ts';

const spec = await readFile(
  new URL('../../integrations/pay-sh/paywall.yml', import.meta.url),
  'utf8',
);

async function withUpstream<T>(
  run: (
    call: (
      path: string,
      headers?: Record<string, string>,
    ) => Promise<{ status: number; body: string }>,
    dir: string,
  ) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-seller-'));
  const store = createReceiptStore(dir);
  const handler = createUpstream({ store, now: () => Date.parse('2026-12-05T10:00:00Z') });
  const server: Server = createServer((req, res) => void handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    return await run(async (path, headers = {}) => {
      const reply = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
      return { status: reply.status, body: await reply.text() };
    }, dir);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('the paywall spec pins the sandbox network and proxies to the local upstream', () => {
  assert.match(spec, /network: ["']localnet["']/);
  assert.match(spec, /type: proxy/);
  assert.ok(spec.includes(`url: http://${UPSTREAM_HOST}:${UPSTREAM_PORT}`));
  assert.match(spec, /path: ["']v1\/market-brief["'][\s\S]*price_usd: 0\.01/);
  assert.doesNotMatch(spec.replace(/^\s*#.*$/gm, ''), /mainnet/);
});

test('the seller command starts only the sandbox gateway', () => {
  const command = createSellerCommand({ PATH: 'p' });
  assert.equal(command.file, 'pay');
  assert.deepEqual(command.args.slice(0, 3), ['--sandbox', 'server', 'start']);
  assert.ok(command.args.some((arg) => arg.endsWith('paywall.yml')));
  assert.ok(command.args.includes('127.0.0.1:1402'));
  for (const env of [{ PAY_CONFIG: 'x' }, { CI: 'true' }, { NO_DNA: '1' }])
    assert.throws(() => createSellerCommand(env), /Unset/);
});

test('only a request to the product route becomes a receipt', async () => {
  await withUpstream(async (call, dir) => {
    assert.equal((await call('/v1/health')).status, 200);
    assert.equal((await call('/nope')).status, 404);
    const store = createReceiptStore(dir);
    assert.deepEqual(await store.list(), []);

    const reply = await call(PRODUCT_PATH, {
      'x-payment-payer': 'PAYER',
      authorization: 'Payment SECRET',
    });
    assert.equal(reply.status, 200);
    assert.equal(JSON.parse(reply.body).sample, true);
    const [receipt] = await store.list();
    assert.equal(receipt?.path, PRODUCT_PATH);
    assert.equal(receipt?.priceUsd, '0.01');
    assert.equal(receipt?.verified, false);
    assert.equal(receipt?.observedAt, '2026-12-05T10:00:00.000Z');
    assert.deepEqual(receipt?.forwarded, { 'x-payment-payer': 'PAYER' });
    assert.doesNotMatch(JSON.stringify(receipt), /SECRET|authorization/i);
  });
});

test('payment headers are bounded and credentials are never kept', () => {
  const kept = forwardedPaymentHeaders({
    authorization: 'Payment A',
    cookie: 'c=1',
    'x-payment-signature': 'S'.repeat(500),
    'payment-receipt': 'R',
    accept: 'text/html',
  });
  assert.deepEqual(Object.keys(kept).sort(), ['payment-receipt', 'x-payment-signature']);
  assert.equal(kept['x-payment-signature']?.length, 200);
});

test('the receipt list keeps the newest fifty', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-seller-'));
  try {
    const store = createReceiptStore(dir);
    await Promise.all(
      Array.from({ length: 55 }, (_, i) =>
        store.add({
          id: String(i),
          observedAt: '2026-12-05T10:00:00.000Z',
          method: 'GET',
          path: PRODUCT_PATH,
          priceUsd: '0.01',
          forwarded: {},
          verified: false,
          provenance: 'test',
        }),
      ),
    );
    assert.equal((await store.list()).length, 50);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function dependencies(overrides: Partial<SellerDependencies> = {}) {
  const events: string[] = [];
  const deps: SellerDependencies = {
    readVersion: () => TESTED_PAY_VERSION,
    writeSpec: async () => {
      events.push('spec written');
      return {
        path: 'spec.yml',
        remove: async () => {
          events.push('spec removed');
        },
      };
    },
    startUpstream: async () => {
      events.push('upstream up');
      const server = createServer();
      server.close = ((callback?: () => void) => {
        events.push('upstream down');
        callback?.();
        return server;
      }) as Server['close'];
      return server;
    },
    runGateway: async (_command: AgenticCommand) => {
      events.push('gateway');
      return 0;
    },
    write: () => undefined,
    ...overrides,
  };
  return { deps, events };
}

test('the seller checks the pay version before starting anything', async () => {
  const { deps, events } = dependencies({ readVersion: () => '0.1.0' });
  await assert.rejects(
    runSeller({ cwd: '.', env: {} }, createReceiptStore('unused'), deps),
    /Expected pay/,
  );
  assert.deepEqual(events, []);
});

test('the seller runs the gateway and always stops the upstream', async () => {
  const ok = dependencies();
  await runSeller({ cwd: '.', env: {} }, createReceiptStore('unused'), ok.deps);
  assert.deepEqual(ok.events, [
    'spec written',
    'upstream up',
    'gateway',
    'upstream down',
    'spec removed',
  ]);

  const failed = dependencies({ runGateway: async () => 3 });
  await assert.rejects(
    runSeller({ cwd: '.', env: {} }, createReceiptStore('unused'), failed.deps),
    /exited with code 3/,
  );
  assert.deepEqual(failed.events, ['spec written', 'upstream up', 'upstream down', 'spec removed']);
});

test('a port clash gets a plain message and other errors pass through', () => {
  const clash = Object.assign(new Error('listen'), { code: 'EADDRINUSE' });
  assert.match(describeListenError(clash).message, /Port 4020 is already in use/);
  const other = Object.assign(new Error('boom'), { code: 'EACCES' });
  assert.equal(describeListenError(other), other);
});

test('with a secret prefix, requests that skip it are refused and not recorded', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-seller-'));
  const store = createReceiptStore(dir);
  const handler = createUpstream({ store, secret: 'abc123' });
  const server: Server = createServer((req, res) => void handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const get = async (path: string) => (await fetch(`http://127.0.0.1:${port}${path}`)).status;
  try {
    assert.equal(await get(PRODUCT_PATH), 404);
    assert.equal(await get(`/abc123x${PRODUCT_PATH}`), 404);
    assert.deepEqual(await store.list(), []);
    assert.equal(await get(`/abc123${PRODUCT_PATH}`), 200);
    assert.equal((await store.list()).length, 1);
    assert.equal(await get('/abc123/v1/health'), 200);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
