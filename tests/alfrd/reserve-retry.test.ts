// CONTRACT §8 step 0r end to end: the golden week through the real routes, the real app/pay and
// the kit's operations, against the in-memory SDP from tests/helpers/fake-sdp.ts. The batch is
// accepted, the CIS reserve transfer fails, and the reserve alone is retried with the same
// reference. Nothing touches the network or spends test funds.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIntentStore } from '../../examples/alfrd-kit/intents.ts';
import { createKitPay } from '../../app/pay/index.ts';
import { createAlfrdRoutes } from '../../app/routes.ts';
import type { Store } from '../../app/core/types.ts';
import { ApiError, type Client, type Fetch } from '../../src/payments/client.ts';
import { fake } from '../helpers/fake-sdp.ts';
import { b, c, sig, wallet } from '../helpers/fixtures.ts';
import { goldenStore } from './fixtures.ts';

const BATCH_EXECUTE = '/v1/payments/transfer-batches/execute';
const TRANSFER_EXECUTE = '/v1/payments/transfers/execute';

// Devnet RPC stand-in: every transaction reads as not finalized yet.
const rpcPending = (async () =>
  new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: null }))) as Fetch;

// The fake SDP never links batch recipients to transfers; this reports both workers settled.
const settledBatch =
  (isSettled: () => boolean) =>
  (inner: Client): Client => ({
    post: (path, body, key) => inner.post(path, body, key),
    async get(path) {
      const v = (await inner.get(path)) as Record<string, any>;
      if (path !== '/v1/payments/transfer-batches/batch_1' || !isSettled()) return v;
      v.recipients = v.recipients.map((r: Record<string, unknown>, i: number) => ({
        ...r,
        status: 'confirmed',
        transferId: `bt_${i}`,
      }));
      v.transfers = v.recipients.map((_: unknown, i: number) => ({
        id: `bt_${i}`,
        status: 'confirmed',
        signature: sig,
        error: null,
      }));
      return v;
    },
  });

async function harness() {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-reserve-retry-'));
  let workersSettled = false;
  const sdp = fake({ usdc: '20000000' });
  const pay = createKitPay({
    client: settledBatch(() => workersSettled)(sdp.client),
    wallet,
    projectId: 'alfrd',
    intents: createIntentStore(dir),
    fetcher: rpcPending,
  });
  const store = goldenStore();
  // The golden seed gives worker B the fake SDP's own wallet address; the kit refuses self-payment.
  store.workers.find((w) => w.id === 'w_b')!.wallet = b;
  let saved: Store = structuredClone(store);
  const handler = createAlfrdRoutes({
    store: { load: () => structuredClone(saved), save: (s) => (saved = structuredClone(s)) },
    pay,
    reserveWallet: c,
  });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const res = await fetch(`${base}/api/alfrd/${path}`, {
      method,
      headers: method === 'POST' ? { Origin: base, 'Content-Type': 'application/json' } : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  return {
    sdp,
    api,
    saved: () => saved,
    settleWorkers: () => (workersSettled = true),
    batches: () => sdp.posts.filter((p) => p.path === BATCH_EXECUTE),
    transfers: () => sdp.posts.filter((p) => p.path === TRANSFER_EXECUTE),
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test(
  'a failed CIS reserve is retried alone with the same reference, and the week ends paid (§8 0r)',
  { todo: 'app/routes.ts preview does not implement CONTRACT v1.2 §8 step 0r yet' },
  async () => {
    const t = await harness();
    try {
      // Pay: the batch is accepted, the reserve transfer is refused by the provider.
      const first = await t.api('POST', 'payruns/preview', { period: '2026-W49' });
      assert.equal(first.status, 200, JSON.stringify(first.body));
      const runId = first.body.run.id;
      const reserveRef = first.body.run.reserve.reference;
      t.sdp.failNextSend(new ApiError('500 PROVIDER_DOWN', 500, false));
      const paid = await t.api('POST', `payruns/${runId}/pay`, { tokens: first.body.tokens });
      assert.equal(paid.status, 200, JSON.stringify(paid.body));
      assert.equal(paid.body.status, 'partially_failed');
      assert.equal(paid.body.reserve.status, 'failed');
      assert.equal(paid.body.error.code, 'PROVIDER_ERROR');
      assert.equal(t.batches().length, 1);
      assert.equal(t.transfers().length, 1);

      // While the workers are still processing, the reserve retry is not offered yet.
      const early = await t.api('POST', 'payruns/preview', { period: '2026-W49' });
      assert.equal(early.status, 409);
      assert.equal(early.body.error.code, 'RUN_IN_PROGRESS');

      // Both workers settle. Refresh keeps the run partially_failed and writes their paid_keys.
      t.settleWorkers();
      const settled = await t.api('GET', `payruns/${runId}`);
      assert.equal(settled.body.status, 'partially_failed', JSON.stringify(settled.body));
      assert.deepEqual(Object.keys(t.saved().paid_keys).sort(), ['w_a:2026-W49', 'w_b:2026-W49']);

      // 0r: preview again. No recalculation, the same run id and reference, and no batch token.
      t.sdp.state.failSend = null;
      const retry = await t.api('POST', 'payruns/preview', { period: '2026-W49' });
      assert.equal(retry.status, 200, JSON.stringify(retry.body));
      assert.equal(retry.body.run.id, runId);
      assert.equal(retry.body.run.reserve.reference, reserveRef);
      assert.equal(retry.body.tokens.payoutToken, '');
      assert.notEqual(retry.body.tokens.reserveToken, '');
      assert.equal(t.batches().length, 1, 'preview sends nothing');
      assert.equal(t.transfers().length, 1, 'preview sends nothing');

      // Pay the reserve alone: one more transfer under the same idempotency key, no second batch.
      const again = await t.api('POST', `payruns/${runId}/pay`, { tokens: retry.body.tokens });
      assert.equal(again.status, 200, JSON.stringify(again.body));
      assert.equal(again.body.status, 'pending');
      assert.equal(t.batches().length, 1, 'the batch is never sent twice');
      assert.equal(t.transfers().length, 2);
      assert.equal(t.transfers()[1]!.key, t.transfers()[0]!.key, 'same reference, same key');

      // The reserve settles and the week is paid. A further preview is refused.
      t.sdp.settle();
      const done = await t.api('GET', `payruns/${runId}`);
      assert.equal(done.body.status, 'paid', JSON.stringify(done.body));
      const closed = await t.api('POST', 'payruns/preview', { period: '2026-W49' });
      assert.equal(closed.status, 409);
      assert.equal(closed.body.error.code, 'ALREADY_PAID');
      assert.equal(t.batches().length, 1);
      assert.equal(t.transfers().length, 2);
    } finally {
      await t.close();
    }
  },
);
