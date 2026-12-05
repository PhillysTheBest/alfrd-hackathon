// app/pay offline tests (CONTRACT §7, §8). The real kit operations run against the in-memory
// SDP from tests/helpers/fake-sdp.ts; nothing touches the network or spends test funds.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIntentStore } from '../../examples/alfrd-kit/intents.ts';
import { createOperations } from '../../examples/alfrd-kit/operations.ts';
import { calcPayRun } from '../../app/core/calc.ts';
import type { PayRun } from '../../app/core/types.ts';
import { createKitPay, createPay, PayError } from '../../app/pay/index.ts';
import { createAlfrdRoutes } from '../../app/routes.ts';
import { ApiError, type Client, type Fetch } from '../../src/payments/client.ts';
import { fake } from '../helpers/fake-sdp.ts';
import { b, c, sig, wallet } from '../helpers/fixtures.ts';
import { goldenStore } from './fixtures.ts';

const NO_TOKENS = { payoutToken: '', reserveToken: '' };
const BATCH_EXECUTE = '/v1/payments/transfer-batches/execute';
const TRANSFER_EXECUTE = '/v1/payments/transfers/execute';

function goldenRun(): PayRun {
  const store = goldenStore();
  // The golden seed gives worker B the fake SDP's own wallet address; the kit refuses self-payment.
  store.workers.find((w) => w.id === 'w_b')!.wallet = b;
  return {
    ...calcPayRun(store, '2026-W49', c),
    id: 'run_2026-W49_1',
    status: 'draft',
    created_at: '2026-12-05T12:00:00.000Z',
  };
}

// Devnet RPC stand-in: every transaction reads as not finalized yet. No test reaches the network.
let rpcCalls = 0;
const rpcPending = (async () => {
  rpcCalls++;
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: null }));
}) as Fetch;

async function setup(options: { usdc?: string; client?: (inner: Client) => Client } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-pay-'));
  const sdp = fake({ usdc: options.usdc ?? '20000000' });
  const client = options.client ? options.client(sdp.client) : sdp.client;
  const intents = createIntentStore(dir);
  let n = 0;
  const operations = createOperations({
    sdp: () => ({ client, wallet }),
    projectId: 'alfrd',
    store: intents,
    now: () => Date.now(),
    newToken: () => `tok-${++n}`,
    approvalMs: 300_000,
    fetcher: rpcPending,
  });
  const pay = createPay({
    operations,
    sdp: () => ({ client, wallet }),
    intents,
    fetcher: rpcPending,
  });
  return {
    sdp,
    operations,
    pay,
    intents,
    batches: () => sdp.posts.filter((p) => p.path === BATCH_EXECUTE),
    transfers: () => sdp.posts.filter((p) => p.path === TRANSFER_EXECUTE),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

const rejectsWith = (work: Promise<unknown>, code: string) =>
  assert.rejects(work, (e: unknown) => e instanceof PayError && e.code === code);

test('golden run: amounts match CONTRACT §5', () => {
  const run = goldenRun();
  assert.deepEqual(
    run.lines.map((l) => [l.reference, l.usdc]),
    [
      ['w_a-2026-W49', '6.952000'],
      ['w_b-2026-W49', '7.200000'],
    ],
  );
  assert.equal(run.reserve.usdc, '1.738000');
  assert.equal(run.payout_reference, 'payrun-2026-W49');
  assert.equal(run.reserve.reference, `cis-2026-W49-${run.hash}`);
});

test('preview sends nothing and returns a token per leg', async () => {
  const t = await setup();
  try {
    const p = await t.pay.previewRun(goldenRun());
    assert.equal(typeof p.payoutToken, 'string');
    assert.equal(typeof p.reserveToken, 'string');
    assert.equal(p.balance, '20.000000');
    assert.equal(t.sdp.posts.length, 0, 'preview must not write to SDP');
  } finally {
    await t.cleanup();
  }
});

test('preview refuses a run the employer cannot cover, before any kit preview', async () => {
  const t = await setup({ usdc: '15889999' });
  try {
    await assert.rejects(
      t.pay.previewRun(goldenRun()),
      (e: unknown) =>
        e instanceof PayError &&
        e.code === 'INSUFFICIENT_FUNDS' &&
        /15\.889999/.test(e.message) &&
        /15\.890000/.test(e.message),
    );
    assert.equal(t.sdp.posts.length, 0);
  } finally {
    await t.cleanup();
  }
});

test('execute pays the batch first, then the reserve with the hash reference as memo', async () => {
  const t = await setup();
  try {
    const run = goldenRun();
    const paid = await t.pay.executeRun(run, await t.pay.previewRun(run));
    assert.equal(paid.status, 'pending');
    assert.equal(paid.batch_id, 'batch_1');
    assert.deepEqual(
      paid.lines.map((l) => l.status),
      ['processing', 'processing'],
    );
    assert.equal(paid.reserve.status, 'processing');
    assert.equal(paid.reserve.signature, sig);
    assert.equal(run.status, 'draft', 'the input run is not mutated');

    const order = t.sdp.posts.map((p) => p.path).filter((p) => p.endsWith('/execute'));
    assert.deepEqual(order, [BATCH_EXECUTE, TRANSFER_EXECUTE]);
    const [batch] = t.batches();
    assert.equal(batch!.body.externalId, 'payrun-2026-W49');
    assert.deepEqual(
      batch!.body.recipients.map((r: { externalId: string; amount: string }) => [
        r.externalId,
        r.amount,
      ]),
      [
        ['w_a-2026-W49', '6.952000'],
        ['w_b-2026-W49', '7.200000'],
      ],
    );
    const [reserve] = t.transfers();
    assert.equal(reserve!.body.memo, run.reserve.reference);
    assert.equal(reserve!.body.amount, '1.738000');
    assert.equal(reserve!.body.destination, c);
  } finally {
    await t.cleanup();
  }
});

test('a repeat gives ALREADY_PAID and never calls execute again', async () => {
  const t = await setup();
  try {
    const run = goldenRun();
    await t.pay.executeRun(run, await t.pay.previewRun(run));
    const posts = t.sdp.posts.length;

    await rejectsWith(t.pay.previewRun(run), 'ALREADY_PAID');
    await assert.rejects(
      t.pay.executeRun(run, NO_TOKENS),
      (e: unknown) =>
        e instanceof PayError && e.code === 'ALREADY_PAID' && e.run?.batch_id === 'batch_1',
    );
    assert.equal(t.sdp.posts.length, posts, 'no SDP write on a repeat');
    assert.equal(t.batches().length, 1);
    assert.equal(t.transfers().length, 1);
  } finally {
    await t.cleanup();
  }
});

test('an unknown outcome gives OUTCOME_UNKNOWN and nothing executes again', async () => {
  const t = await setup();
  try {
    const run = goldenRun();
    const tokens = await t.pay.previewRun(run);
    t.sdp.state.failBatch = new Error('socket hang up');
    await rejectsWith(t.pay.executeRun(run, tokens), 'OUTCOME_UNKNOWN');
    assert.equal(t.batches().length, 1);
    assert.equal(t.transfers().length, 0, 'the reserve waits while the batch is unknown');
    assert.equal((await t.intents.read('payout', run.payout_reference))?.status, 'unknown');

    t.sdp.state.failBatch = null;
    await rejectsWith(t.pay.previewRun(run), 'OUTCOME_UNKNOWN');
    await rejectsWith(
      t.pay.executeRun(run, { payoutToken: 'tok-stale', reserveToken: '' }),
      'OUTCOME_UNKNOWN',
    );
    await rejectsWith(t.pay.refreshRun(run), 'OUTCOME_UNKNOWN');
    assert.equal(t.batches().length, 1, 'never resend while the outcome is unknown');
    assert.equal(t.transfers().length, 0);
  } finally {
    await t.cleanup();
  }
});

test('a provider error, then a retry, reuses identical references', async () => {
  const t = await setup();
  try {
    const run = goldenRun();
    t.sdp.state.failBatch = new ApiError('422 RECIPIENT_REJECTED', 422, false);
    await rejectsWith(t.pay.executeRun(run, await t.pay.previewRun(run)), 'PROVIDER_ERROR');
    assert.equal(t.transfers().length, 0, 'no reserve after a failed batch');

    t.sdp.state.failBatch = null;
    const retried = await t.pay.executeRun(run, await t.pay.previewRun(run));
    assert.equal(retried.status, 'pending');
    assert.equal(retried.error, undefined);

    const [a, b2] = t.batches();
    assert.equal(t.batches().length, 2);
    assert.equal(b2!.key, a!.key, 'same idempotency key');
    assert.equal(b2!.body.externalId, a!.body.externalId);
    assert.deepEqual(
      b2!.body.recipients.map((r: { externalId: string; amount: string }) => [
        r.externalId,
        r.amount,
      ]),
      a!.body.recipients.map((r: { externalId: string; amount: string }) => [
        r.externalId,
        r.amount,
      ]),
    );
    assert.equal(t.transfers()[0]!.body.memo, run.reserve.reference);
  } finally {
    await t.cleanup();
  }
});

test('a reserve error after the batch is accepted is recorded, and a retry sends only the reserve', async () => {
  const t = await setup();
  try {
    const run = goldenRun();
    t.sdp.failNextSend(new ApiError('500 PROVIDER_DOWN', 500, false));
    const first = await t.pay.executeRun(run, await t.pay.previewRun(run));
    assert.equal(first.status, 'partially_failed');
    assert.equal(first.error?.code, 'PROVIDER_ERROR');
    assert.equal(first.batch_id, 'batch_1');
    assert.equal(first.reserve.status, 'failed');

    t.sdp.state.failSend = null;
    const tokens = await t.pay.previewRun(run);
    assert.equal(tokens.payoutToken, '', 'the accepted batch is not previewed again (CONTRACT §7)');
    assert.notEqual(tokens.reserveToken, '');
    const retried = await t.pay.executeRun(run, tokens);
    assert.equal(retried.status, 'pending');
    assert.equal(t.batches().length, 1);
    assert.equal(t.transfers().length, 2);
    assert.equal(t.transfers()[1]!.key, t.transfers()[0]!.key);
  } finally {
    await t.cleanup();
  }
});

test('changed hours after sending give TERMS_CHANGED', async () => {
  const t = await setup();
  try {
    const run = goldenRun();
    await t.pay.executeRun(run, await t.pay.previewRun(run));
    const changed = structuredClone(run);
    changed.lines[0]!.usdc = '7.000000';
    await rejectsWith(t.pay.previewRun(changed), 'TERMS_CHANGED');
    await rejectsWith(t.pay.executeRun(changed, NO_TOKENS), 'TERMS_CHANGED');
    assert.equal(t.batches().length, 1);
  } finally {
    await t.cleanup();
  }
});

test('a run with no CIS skips the reserve leg', async () => {
  const t = await setup();
  try {
    const run = goldenRun();
    run.lines = run.lines.filter((l) => l.cis_pence === 0);
    run.totals = { gross_pence: 72000, cis_pence: 0, net_pence: 72000 };
    const tokens = await t.pay.previewRun(run);
    assert.equal(tokens.reserveToken, '');
    const out = await t.pay.executeRun(run, tokens);
    assert.equal(out.status, 'pending');
    assert.equal(t.batches().length, 1);
    assert.equal(t.transfers().length, 0);
  } finally {
    await t.cleanup();
  }
});

// The fake SDP never links batch recipients to transfers; this reports them settled on chain.
const settledBatch =
  (isSettled: () => boolean = () => true) =>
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
        status: i === 0 ? 'finalized' : 'confirmed',
        signature: sig,
        error: null,
      }));
      return v;
    },
  });

test('refresh reads each leg, maps signatures, and never sends', async () => {
  const t = await setup({ client: settledBatch() });
  try {
    const run = goldenRun();
    const sent = await t.pay.executeRun(run, await t.pay.previewRun(run));
    t.sdp.settle();
    const posts = t.sdp.posts.length;
    const fresh = await t.pay.refreshRun(sent);
    assert.equal(t.sdp.posts.length, posts, 'refresh must not write to SDP');
    assert.deepEqual(
      fresh.lines.map((l) => [l.status, l.signature]),
      [
        ['finalized', sig],
        ['confirmed', sig],
      ],
    );
    assert.equal(fresh.reserve.status, 'finalized');
    assert.equal(fresh.reserve.signature, sig);
  } finally {
    await t.cleanup();
  }
});

test('refresh of a never-sent run changes nothing', async () => {
  const t = await setup();
  try {
    const run = goldenRun();
    assert.deepEqual(await t.pay.refreshRun(run), run);
    assert.equal(t.sdp.posts.length, 0);
  } finally {
    await t.cleanup();
  }
});

test('verifyLeg reports a transaction that is not finalized yet', async () => {
  const t = await setup();
  try {
    const r = await t.pay.verifyLeg(sig, b, '7.200000');
    assert.equal(r.matchesExpected, false);
    assert.equal(r.rejections[0]?.code, 'not_finalized');
    assert.equal(r.explorer, `https://explorer.solana.com/tx/${sig}?cluster=devnet`);
  } finally {
    await t.cleanup();
  }
});

test('a missing SDP setup gives NOT_CONFIGURED', async () => {
  const t = await setup();
  try {
    const pay = createPay({
      operations: t.operations,
      sdp: () => {
        throw new Error('Set SDP_API_KEY');
      },
      intents: t.intents,
    });
    await rejectsWith(pay.previewRun(goldenRun()), 'NOT_CONFIGURED');
  } finally {
    await t.cleanup();
  }
});

test('through the real routes: preview, pay, pending, paid, then a repeat is refused', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-pay-routes-'));
  let onChain = false;
  const sdp = fake({ usdc: '20000000' });
  const client = settledBatch(() => onChain)(sdp.client);
  const pay = createKitPay({
    client,
    wallet,
    projectId: 'alfrd',
    intents: createIntentStore(dir),
    fetcher: rpcPending,
  });
  const store = goldenStore();
  store.workers.find((w) => w.id === 'w_b')!.wallet = b;
  let saved = structuredClone(store);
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
  const executes = () => sdp.posts.filter((p) => p.path.endsWith('/execute')).length;
  try {
    const preview = await api('POST', 'payruns/preview', { period: '2026-W49' });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(executes(), 0);

    const paid = await api('POST', `payruns/${preview.body.run.id}/pay`, {
      tokens: preview.body.tokens,
    });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    assert.equal(paid.body.status, 'pending');
    assert.equal(executes(), 2, 'one batch and one reserve transfer');

    const busy = await api('POST', 'payruns/preview', { period: '2026-W49' });
    assert.equal(busy.status, 409);
    assert.equal(busy.body.error.code, 'RUN_IN_PROGRESS');

    onChain = true;
    sdp.settle();
    const done = await api('GET', `payruns/${preview.body.run.id}`);
    assert.equal(done.body.status, 'paid', JSON.stringify(done.body));
    assert.deepEqual(Object.keys(saved.paid_keys).sort(), ['w_a:2026-W49', 'w_b:2026-W49']);

    const again = await api('POST', 'payruns/preview', { period: '2026-W49' });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'ALREADY_PAID');
    assert.equal(executes(), 2, 'nothing sent twice');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('an expired or invalid approval gives PROVIDER_ERROR and sends nothing', async () => {
  const t = await setup();
  try {
    const run = goldenRun();
    await t.pay.previewRun(run);
    await rejectsWith(
      t.pay.executeRun(run, { payoutToken: 'tok-expired', reserveToken: 'tok-expired' }),
      'PROVIDER_ERROR',
    );
    await rejectsWith(t.pay.executeRun(run, NO_TOKENS), 'PROVIDER_ERROR');
    assert.equal(t.sdp.posts.length, 0);
    const retried = await t.pay.executeRun(run, await t.pay.previewRun(run));
    assert.equal(retried.status, 'pending');
  } finally {
    await t.cleanup();
  }
});

// The batch as SDP may report it: every recipient settled, its transfer linked only by id.
const unlinkedBatch =
  (transferId: string | null, status = 'confirmed') =>
  (inner: Client): Client => ({
    post: (path, body, key) => inner.post(path, body, key),
    async get(path) {
      const v = (await inner.get(path)) as Record<string, any>;
      if (path !== '/v1/payments/transfer-batches/batch_1') return v;
      v.recipients = v.recipients.map((r: Record<string, unknown>) => ({
        ...r,
        status,
        transferId,
      }));
      v.transfers = [];
      return v;
    },
  });

test('refresh reads a transfer the batch does not list, by its id', async () => {
  const t = await setup({ client: unlinkedBatch('xfr1') });
  try {
    const run = goldenRun();
    const sent = await t.pay.executeRun(run, await t.pay.previewRun(run));
    t.sdp.settle();
    const fresh = await t.pay.refreshRun(sent);
    assert.deepEqual(
      fresh.lines.map((l) => [l.status, l.signature]),
      [
        ['finalized', sig],
        ['finalized', sig],
      ],
    );
  } finally {
    await t.cleanup();
  }
});

test('a settled leg with no signature stays processing, so the week is not marked paid', async () => {
  const t = await setup({ client: unlinkedBatch(null) });
  try {
    const run = goldenRun();
    const sent = await t.pay.executeRun(run, await t.pay.previewRun(run));
    const fresh = await t.pay.refreshRun(sent);
    assert.deepEqual(
      fresh.lines.map((l) => [l.status, l.signature]),
      [
        ['processing', undefined],
        ['processing', undefined],
      ],
    );
  } finally {
    await t.cleanup();
  }
});

test('refresh makes one batch read and one transfer read, and no chain RPC call', async () => {
  const t = await setup({ client: settledBatch() });
  try {
    const run = goldenRun();
    const sent = await t.pay.executeRun(run, await t.pay.previewRun(run));
    const before = { calls: t.sdp.calls.length, rpc: rpcCalls };
    await t.pay.refreshRun(sent);
    assert.deepEqual(t.sdp.calls.slice(before.calls), [
      'GET /v1/payments/transfer-batches/batch_1',
      'GET /v1/payments/transfers/xfr1',
    ]);
    assert.equal(rpcCalls, before.rpc);
  } finally {
    await t.cleanup();
  }
});

test('refresh clears a recovered line error and reports a failed reserve with a reason', async () => {
  const t = await setup({ client: settledBatch() });
  try {
    const run = goldenRun();
    const sent = await t.pay.executeRun(run, await t.pay.previewRun(run));
    sent.lines[0]!.error = 'earlier hiccup';
    t.sdp.state.transferStatus = 'failed';
    const fresh = await t.pay.refreshRun(sent);
    assert.equal(fresh.lines[0]!.error, undefined);
    assert.equal(fresh.reserve.status, 'failed');
    assert.equal(fresh.error?.code, 'PROVIDER_ERROR');
    assert.match(fresh.error!.message, /CIS reserve transfer failed/);
  } finally {
    await t.cleanup();
  }
});

test('an intent left "submitted" by a crash is treated as unknown and never resent', async () => {
  const t = await setup();
  try {
    const run = goldenRun();
    const tokens = await t.pay.previewRun(run);
    t.sdp.state.failBatch = new Error('process stopped mid-call');
    await rejectsWith(t.pay.executeRun(run, tokens), 'OUTCOME_UNKNOWN');
    const left = await t.intents.read('payout', run.payout_reference);
    await t.intents.write({ ...left!, status: 'submitted' });
    t.sdp.state.failBatch = null;

    await rejectsWith(t.pay.previewRun(run), 'OUTCOME_UNKNOWN');
    await rejectsWith(
      t.pay.executeRun(run, { payoutToken: 'tok-stale', reserveToken: '' }),
      'OUTCOME_UNKNOWN',
    );
    await rejectsWith(t.pay.refreshRun(run), 'OUTCOME_UNKNOWN');
    assert.equal(t.batches().length, 1);
  } finally {
    await t.cleanup();
  }
});

// Review fixes (independent review of app/pay, issue #40). Each case was reproduced first.
const BALANCE = '/v1/payments/wallets/privy_1/balances';
const balanceHooks =
  (h: { low?: () => boolean; down?: () => boolean; settled?: () => boolean }) =>
  (inner: Client): Client => ({
    post: (path, body, key) => inner.post(path, body, key),
    async get(path) {
      if (path === BALANCE && h.down?.()) throw new ApiError('fetch failed', null, true);
      const v = (await inner.get(path)) as Record<string, any>;
      if (path === BALANCE && h.low?.()) v.walletBalances.balances[0].amount = '1000000';
      if (path === '/v1/payments/transfer-batches/batch_1' && h.settled?.()) {
        v.recipients = v.recipients.map((r: Record<string, unknown>, i: number) => ({
          ...r,
          status: 'confirmed',
          transferId: `bt_${i}`,
        }));
        v.transfers = v.recipients.map((_: unknown, i: number) => ({
          id: `bt_${i}`,
          status: 'finalized',
          signature: sig,
          error: null,
        }));
      }
      return v;
    },
  });

test('a reserve the kit refused before sending can be retried, not stuck as unknown', async () => {
  let low = false;
  const t = await setup({ client: balanceHooks({ low: () => low }) });
  try {
    const run = goldenRun();
    const tokens = await t.pay.previewRun(run);
    low = true;
    const out = await t.pay.executeRun(run, tokens);
    assert.equal(out.status, 'partially_failed');
    assert.equal(out.error?.code, 'INSUFFICIENT_FUNDS');
    assert.equal(t.transfers().length, 0);
    assert.equal((await t.intents.read('transfer', run.reserve.reference))?.status, 'error');
    low = false;
    await t.pay.refreshRun(out);
    const retry = await t.pay.previewRun(out);
    assert.equal(retry.payoutToken, '');
    assert.notEqual(retry.reserveToken, '');
  } finally {
    await t.cleanup();
  }
});

test('a failed balance read before the reserve send is a retryable PROVIDER_ERROR', async () => {
  let down = false;
  const t = await setup({ client: balanceHooks({ down: () => down }) });
  try {
    const run = goldenRun();
    const tokens = await t.pay.previewRun(run);
    down = true;
    const out = await t.pay.executeRun(run, tokens);
    assert.equal(out.status, 'partially_failed');
    assert.equal(out.error?.code, 'PROVIDER_ERROR');
    assert.equal(t.transfers().length, 0);
    assert.equal((await t.intents.read('transfer', run.reserve.reference))?.status, 'error');
  } finally {
    await t.cleanup();
  }
});

test('an unknown reserve does not stop the paid batch from settling', async () => {
  const t = await setup({ client: balanceHooks({ settled: () => true }) });
  try {
    const run = goldenRun();
    const tokens = await t.pay.previewRun(run);
    t.sdp.failNextSend(new Error('socket hang up'));
    const out = await t.pay.executeRun(run, tokens);
    assert.equal(out.status, 'unknown');
    const fresh = await t.pay.refreshRun(out);
    assert.deepEqual(
      fresh.lines.map((l) => [l.status, l.signature]),
      [
        ['finalized', sig],
        ['finalized', sig],
      ],
    );
    assert.equal(fresh.error?.code, 'OUTCOME_UNKNOWN');
    assert.equal(t.transfers().length, 1, 'never resent');
  } finally {
    await t.cleanup();
  }
});

test('a reserve that failed on chain after SDP accepted it is not reported as ALREADY_PAID', async () => {
  const t = await setup({ client: balanceHooks({ settled: () => true }) });
  try {
    const run = goldenRun();
    const out = await t.pay.executeRun(run, await t.pay.previewRun(run));
    t.sdp.state.transferStatus = 'failed';
    const fresh = await t.pay.refreshRun(out);
    assert.equal(fresh.reserve.status, 'failed');
    await rejectsWith(t.pay.previewRun(fresh), 'PROVIDER_ERROR');
  } finally {
    await t.cleanup();
  }
});

test('execute never reports a leg confirmed without a signature', async () => {
  const t = await setup();
  try {
    const run = goldenRun();
    const tokens = await t.pay.previewRun(run);
    t.sdp.state.batchStatus = 'confirmed';
    const out = await t.pay.executeRun(run, tokens);
    assert.deepEqual(
      out.lines.map((l) => [l.status, l.signature]),
      [
        ['processing', undefined],
        ['processing', undefined],
      ],
    );
  } finally {
    await t.cleanup();
  }
});

test('createKitPay without a project id refuses before any approval is issued', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-pay-noproj-'));
  const sdp = fake({ usdc: '20000000' });
  try {
    const pay = createKitPay({
      client: sdp.client,
      wallet,
      projectId: undefined,
      intents: createIntentStore(dir),
      fetcher: rpcPending,
    });
    await rejectsWith(pay.previewRun(goldenRun()), 'NOT_CONFIGURED');
    assert.equal(sdp.posts.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
