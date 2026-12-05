import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcPayRun, penceToUsdc } from '../../app/core/calc.ts';
import { RESERVE, goldenStore } from './fixtures.ts';

test('30% worker: gross 10001 gives CIS 3000 and net 7001 (floor favours the worker)', () => {
  const store = goldenStore();
  store.workers = [{ ...store.workers[1]!, rate_pence: 10001, cis_status: 'unregistered' }];
  store.entries = store.entries.filter((e) => e.id === 'e_b_1');
  const [line] = calcPayRun(store, '2026-W49', RESERVE).lines;
  assert.deepEqual([line?.gross_pence, line?.cis_pence, line?.net_pence], [10001, 3000, 7001]);
});

test('hourly rounding happens once on the week total', () => {
  const store = goldenStore();
  store.workers[0]!.rate_pence = 1001; // 2370 × 1001 / 60 = 39539.5 → 39539
  const [a] = calcPayRun(store, '2026-W49', RESERVE).lines;
  assert.equal(a?.gross_pence, 39539);
});

test('submitted and rejected entries are never paid; other weeks are ignored', () => {
  const store = goldenStore();
  store.entries[0]!.status = 'submitted';
  store.entries.push({ ...store.entries[1]!, id: 'e_a_9', date: '2026-12-07' });
  const [a] = calcPayRun(store, '2026-W49', RESERVE).lines;
  assert.deepEqual(a?.entry_ids, ['e_a_2', 'e_a_3', 'e_a_4', 'e_a_5']);
});

test('nothing approved throws NOTHING_APPROVED', () => {
  assert.throws(() => calcPayRun(goldenStore(), '2026-W50', RESERVE), { code: 'NOTHING_APPROVED' });
});

test('penceToUsdc uses demo scale and rejects non-integers', () => {
  assert.equal(penceToUsdc(69520), '6.952000');
  assert.equal(penceToUsdc(1), '0.000100');
  assert.throws(() => penceToUsdc(1.5), { code: 'BAD_AMOUNT' });
});

// Audit fix 5: the kit caps a payout batch at 100 test USDC (src/payments/payouts.ts, DEMO_MAX in
// src/payments/values.ts), i.e. 1,000,000 pence at demo scale. Over it, calc throws a coded error.
test('a batch over 100 test USDC is BAD_AMOUNT; exactly 100 is allowed', () => {
  const store = goldenStore();
  // w_a nets 69520 p; w_b has 4 approved days. 69520 + 4 × 232620 = 1,000,000 p = 100 test USDC.
  store.workers[1]!.rate_pence = 232_620;
  const run = calcPayRun(store, '2026-W49', RESERVE);
  assert.equal(
    run.lines.reduce((s, l) => s + l.net_pence, 0),
    1_000_000,
  );
  store.workers[1]!.rate_pence = 232_621;
  assert.throws(
    () => calcPayRun(store, '2026-W49', RESERVE),
    (e: Error & { code?: string }) => e.code === 'BAD_AMOUNT' && /100 test USDC/.test(e.message),
  );
});

test('approved expenses count towards the 100 test USDC batch cap', () => {
  const store = goldenStore();
  store.workers[1]!.rate_pence = 232_620; // exactly at the cap
  store.expenses = [
    {
      id: 'x_a_1',
      worker_id: 'w_a',
      job_id: 'job_1',
      date: '2026-12-02',
      amount_pence: 1,
      what: 'Fuel',
      status: 'approved',
    },
  ];
  assert.throws(
    () => calcPayRun(store, '2026-W49', RESERVE),
    (e: Error & { code?: string }) => e.code === 'BAD_AMOUNT',
  );
});
