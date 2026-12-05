// CONTRACT v1.4: approved expenses ride in the worker leg, outside CIS and the §4 hash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvedExpenses, calcPayRun } from '../../app/core/calc.ts';
import { canonicalText } from '../../app/core/hash.ts';
import { payslipFor } from '../../app/core/payslip.ts';
import { settleRun } from '../../app/core/runs.ts';
import type { Expense, Store } from '../../app/core/types.ts';
import { GOLDEN_CANONICAL, GOLDEN_HASH, RESERVE, goldenStore } from './fixtures.ts';

const x = (
  id: string,
  worker_id: string,
  date: string,
  amount_pence: number,
  status: Expense['status'] = 'approved',
): Expense => ({
  id,
  worker_id,
  job_id: 'job_leeds_01_1',
  date,
  amount_pence,
  what: 'Fuel',
  status,
});

function withExpenses(...expenses: Expense[]): Store {
  return { ...goldenStore(), expenses };
}

test('a store without expenses gives the golden run, byte for byte', () => {
  const plain = calcPayRun(goldenStore(), '2026-W49', RESERVE);
  const empty = calcPayRun(withExpenses(), '2026-W49', RESERVE);
  assert.equal(JSON.stringify(empty), JSON.stringify(plain));
  assert.equal(plain.hash, GOLDEN_HASH);
  for (const l of plain.lines) {
    assert.equal('expense_ids' in l, false);
    assert.equal('expenses_pence' in l, false);
  }
  assert.equal('expenses_pence' in plain.totals, false);
});

test('approved expenses add to the worker leg, not to CIS, the reserve or the hash', () => {
  const store = withExpenses(
    x('x_a_2', 'w_a', '2026-12-03', 999),
    x('x_a_1', 'w_a', '2026-12-02', 4250),
  );
  const run = calcPayRun(store, '2026-W49', RESERVE);
  const [a, b] = run.lines;
  assert.deepEqual(
    [a?.gross_pence, a?.cis_pence, a?.net_pence, a?.expense_ids, a?.expenses_pence, a?.usdc],
    [86900, 17380, 69520, ['x_a_1', 'x_a_2'], 5249, '7.476900'], // (69520 + 5249) × 100 base units
  );
  assert.equal(b?.usdc, '7.200000');
  assert.equal('expense_ids' in b!, false);
  assert.deepEqual(run.totals, {
    gross_pence: 158900,
    cis_pence: 17380,
    net_pence: 141520,
    expenses_pence: 5249,
  });
  assert.equal(run.reserve.usdc, '1.738000');
  assert.equal(run.reserve.reference, `cis-2026-W49-${GOLDEN_HASH}`);
  assert.equal(run.hash, GOLDEN_HASH);
  assert.equal(canonicalText(store, run), GOLDEN_CANONICAL);
  assert.equal(a?.reference, 'w_a-2026-W49'); // same leg, same reference: no second wallet in the batch
});

test('CIS is on labour only, at 30% too', () => {
  const store = withExpenses(x('x_b_1', 'w_b', '2026-12-01', 1001));
  store.workers[1]!.cis_status = 'unregistered';
  const [, b] = calcPayRun(store, '2026-W49', RESERVE).lines;
  // 72000 gross → 21600 CIS, net 50400; the 1001 p expense is not taxed.
  assert.deepEqual(
    [b?.cis_pence, b?.net_pence, b?.expenses_pence, b?.usdc],
    [21600, 50400, 1001, '5.140100'],
  );
});

test('submitted, rejected, other-week and other-worker expenses are left out', () => {
  const store = withExpenses(
    x('x_a_1', 'w_a', '2026-12-02', 100),
    x('x_a_2', 'w_a', '2026-12-02', 200, 'submitted'),
    x('x_a_3', 'w_a', '2026-12-02', 400, 'rejected'),
    x('x_a_4', 'w_a', '2026-12-07', 800), // 2026-W50
    x('x_c_1', 'w_c', '2026-12-02', 1600), // no such worker in the run
  );
  const run = calcPayRun(store, '2026-W49', RESERVE);
  assert.deepEqual(run.lines[0]?.expense_ids, ['x_a_1']);
  assert.equal(run.lines[0]?.expenses_pence, 100);
  assert.equal(run.totals.expenses_pence, 100);
  assert.equal(run.hash, GOLDEN_HASH);
  assert.deepEqual(
    approvedExpenses(store, 'w_a', '2026-W50').map((e) => e.id),
    ['x_a_4'],
  );
});

test('expenses alone never make a pay run', () => {
  const store = withExpenses(x('x_a_1', 'w_a', '2026-12-08', 100));
  assert.throws(() => calcPayRun(store, '2026-W50', RESERVE), { code: 'NOTHING_APPROVED' });
});

test('a non-integer or non-positive expense is refused', () => {
  for (const amount of [0, -1, 1.5])
    assert.throws(
      () => calcPayRun(withExpenses(x('x_a_1', 'w_a', '2026-12-02', amount)), '2026-W49', RESERVE),
      { code: 'BAD_AMOUNT' },
    );
});

test('the payslip lists the expenses the leg paid back, and the hash still checks', () => {
  const store = withExpenses(x('x_a_1', 'w_a', '2026-12-02', 4250));
  const calc = calcPayRun(store, '2026-W49', RESERVE);
  const sig = '1'.repeat(63) + 'A';
  settleRun(store, {
    ...calc,
    id: 'run_2026-W49_1',
    status: 'pending',
    created_at: '2026-12-05T10:00:00.000Z',
    lines: calc.lines.map((l) => ({ ...l, status: 'confirmed' as const, signature: sig })),
    reserve: { ...calc.reserve, status: 'confirmed' as const, signature: sig },
  });
  const slip = payslipFor(store, 'w_a', '2026-W49');
  assert.deepEqual(
    [slip.net_pence, slip.expenses_pence, slip.usdc, slip.hash],
    [69520, 4250, '7.377000', GOLDEN_HASH],
  );
  assert.deepEqual(slip.expenses, [
    { id: 'x_a_1', date: '2026-12-02', job_id: 'job_leeds_01_1', what: 'Fuel', amount_pence: 4250 },
  ]);
  const slipB = payslipFor(store, 'w_b', '2026-W49');
  assert.equal('expenses' in slipB, false);
});
