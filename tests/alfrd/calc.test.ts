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
