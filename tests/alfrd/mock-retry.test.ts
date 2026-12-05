// The CONTRACT §8 0r retry as demoed with `ALFRD_PAY=mock ALFRD_MOCK_EXECUTE=RESERVE_FAILED,accept`:
// the real routes and app/core with the MOCK app/pay. The batch is accepted, the CIS reserve
// fails, and the reserve alone is retried under the same reference. Nothing leaves the process.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Store } from '../../app/core/types.ts';
import { createMockPay } from '../../app/mock-pay.ts';
import { createAlfrdRoutes } from '../../app/routes.ts';
import { GOLDEN_HASH, RESERVE, goldenStore } from './fixtures.ts';

const W49 = '2026-W49';

test('MOCK RESERVE_FAILED,accept: the reserve is retried alone and the week ends paid (§8 0r)', async () => {
  const pay = createMockPay({ execute: ['RESERVE_FAILED', 'accept'] });
  let saved: Store = goldenStore();
  const handler = createAlfrdRoutes({
    store: { load: () => structuredClone(saved), save: (s) => (saved = structuredClone(s)) },
    pay,
    reserveWallet: RESERVE,
    mockPay: true,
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
    assert.equal(res.headers.get('X-Alfrd-Mock'), 'pay');
    return { status: res.status, body: (await res.json()) as any };
  };

  try {
    const first = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.run.hash, GOLDEN_HASH);
    const runId = first.body.run.id;
    const reserveRef = first.body.run.reserve.reference;
    assert.match(reserveRef, /^cis-2026-W49-/);
    assert.notEqual(first.body.tokens.payoutToken, '');

    // Batch accepted, reserve refused.
    const paid = await api('POST', `payruns/${runId}/pay`, { tokens: first.body.tokens });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    assert.equal(paid.body.status, 'partially_failed');
    assert.equal(paid.body.reserve.status, 'failed');
    assert.equal(paid.body.error.code, 'PROVIDER_ERROR');

    // Workers still processing: no retry yet.
    const early = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(early.status, 409);
    assert.equal(early.body.error.code, 'RUN_IN_PROGRESS');

    // Mock refresh settles the worker legs; the reserve stays failed.
    const settled = await api('GET', `payruns/${runId}`);
    assert.equal(settled.body.status, 'partially_failed', JSON.stringify(settled.body));
    assert.equal(settled.body.reserve.status, 'failed');
    assert.deepEqual(Object.keys(saved.paid_keys).sort(), ['w_a:2026-W49', 'w_b:2026-W49']);
    const workerSigs = settled.body.lines.map((l: { signature: string }) => l.signature);

    // 0r preview: same run, same cis- reference, no batch token.
    const retry = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(retry.body.run.id, runId);
    assert.equal(retry.body.run.reserve.reference, reserveRef);
    assert.equal(retry.body.tokens.payoutToken, '');
    assert.notEqual(retry.body.tokens.reserveToken, '');

    const again = await api('POST', `payruns/${runId}/pay`, { tokens: retry.body.tokens });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.id, runId);
    assert.equal(again.body.reserve.reference, reserveRef);
    assert.equal(pay.calls.execute.length, 2);
    assert.equal(pay.calls.execute[1]!.payoutToken, '', 'no new worker payout');

    const done = await api('GET', `payruns/${runId}`);
    assert.equal(done.body.status, 'paid', JSON.stringify(done.body));
    assert.equal(done.body.reserve.status, 'confirmed');
    assert.deepEqual(
      done.body.lines.map((l: { signature: string }) => l.signature),
      workerSigs,
      'worker legs untouched',
    );
    assert.equal(saved.payruns.filter((r) => r.period === W49).length, 1, 'one run for the week');

    const closed = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(closed.status, 409);
    assert.equal(closed.body.error.code, 'ALREADY_PAID');
    assert.equal(pay.calls.execute.length, 2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
