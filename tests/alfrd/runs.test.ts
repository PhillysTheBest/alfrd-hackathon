import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcPayRun } from '../../app/core/calc.ts';
import { alreadyPaid, attention, nextRunId, settleRun } from '../../app/core/runs.ts';
import type { PayRun, Store } from '../../app/core/types.ts';
import { RESERVE, goldenStore } from './fixtures.ts';

const SIG = '1'.repeat(63) + '2';
const now = new Date('2026-12-05T12:00:00Z');

function pending(store: Store): PayRun {
  const run: PayRun = {
    ...calcPayRun(store, '2026-W49', RESERVE),
    id: nextRunId(store, '2026-W49'),
    status: 'pending',
    created_at: now.toISOString(),
  };
  store.payruns.push(run);
  return run;
}

test('nextRunId counts up per period', () => {
  const store = goldenStore();
  assert.equal(nextRunId(store, '2026-W49'), 'run_2026-W49_1');
  pending(store);
  assert.equal(nextRunId(store, '2026-W49'), 'run_2026-W49_2');
});

test('settleRun: still processing stays pending and writes no paid_keys', () => {
  const store = goldenStore();
  const run = pending(store);
  run.lines[0]!.status = 'processing';
  assert.equal(settleRun(store, run, now).status, 'pending');
  assert.deepEqual(store.paid_keys, {});
});

test('settleRun: a confirmed leg writes its paid_key even before the run is paid', () => {
  const store = goldenStore();
  const run = pending(store);
  Object.assign(run.lines[0]!, { status: 'confirmed', signature: SIG });
  settleRun(store, run, now);
  assert.equal(run.status, 'pending');
  assert.deepEqual(store.paid_keys['w_a:2026-W49'], { run_id: run.id, signature: SIG });
  assert.equal(alreadyPaid(store, '2026-W49', ['w_a', 'w_b']), null);
});

test('settleRun: all legs done → paid; then alreadyPaid returns the signatures', () => {
  const store = goldenStore();
  const run = pending(store);
  for (const l of run.lines) Object.assign(l, { status: 'finalized', signature: SIG });
  run.reserve.status = 'confirmed';
  settleRun(store, run, now);
  assert.equal(run.status, 'paid');
  assert.equal(run.paid_at, now.toISOString());
  assert.deepEqual(
    alreadyPaid(store, '2026-W49', ['w_a', 'w_b'])?.map((p) => p.worker_id),
    ['w_a', 'w_b'],
  );
});

test('settleRun: a failed leg → partially_failed, shown under attention.failed', () => {
  const store = goldenStore();
  const run = pending(store);
  Object.assign(run.lines[0]!, { status: 'confirmed', signature: SIG });
  Object.assign(run.lines[1]!, { status: 'failed', error: 'account frozen' });
  settleRun(store, run, now);
  assert.equal(run.status, 'partially_failed');
  const a = attention(store);
  assert.deepEqual(
    a.failed.map((r) => r.id),
    [run.id],
  );
  assert.equal(a.pending.length, 0);
});

test('attention lists submitted entries and unknown runs', () => {
  const store = goldenStore();
  store.entries[0]!.status = 'submitted';
  pending(store).status = 'unknown';
  const a = attention(store);
  assert.deepEqual(
    a.submitted.map((e) => e.id),
    ['e_a_1'],
  );
  assert.equal(a.unknown.length, 1);
});

test('settleRun: a week with no CIS is paid without a reserve leg', () => {
  const store = goldenStore();
  // Only w_b (gross, 0% CIS) approved: cis_pence is 0 and app/pay sends no reserve transfer.
  for (const e of store.entries) if (e.worker_id === 'w_a') e.status = 'submitted';
  const run = pending(store);
  assert.equal(run.totals.cis_pence, 0);
  Object.assign(run.lines[0]!, { status: 'processing' });
  assert.equal(settleRun(store, run, now).status, 'pending');
  Object.assign(run.lines[0]!, { status: 'confirmed', signature: SIG });
  assert.equal(run.reserve.status, undefined);
  assert.equal(settleRun(store, run, now).status, 'paid');
  assert.equal(run.paid_at, now.toISOString());
  assert.deepEqual(alreadyPaid(store, '2026-W49', ['w_b']), [
    { worker_id: 'w_b', run_id: run.id, signature: SIG },
  ]);
});
