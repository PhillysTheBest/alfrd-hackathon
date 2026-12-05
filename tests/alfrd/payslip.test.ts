import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcPayRun } from '../../app/core/calc.ts';
import { payslipFor } from '../../app/core/payslip.ts';
import type { Store } from '../../app/core/types.ts';
import { GOLDEN_CANONICAL, GOLDEN_HASH, RESERVE, goldenStore } from './fixtures.ts';

const SIG_A = '1'.repeat(63) + '2';
const SIG_R = '1'.repeat(63) + '3';

function paidStore(): Store {
  const store = goldenStore();
  const calc = calcPayRun(store, '2026-W49', RESERVE);
  const run = {
    ...calc,
    id: 'run_2026-W49_1',
    status: 'paid' as const,
    created_at: '2026-12-05T12:00:00.000Z',
  };
  run.lines[0]!.status = 'confirmed';
  run.lines[0]!.signature = SIG_A;
  run.reserve.status = 'finalized';
  run.reserve.signature = SIG_R;
  store.payruns.push(run);
  store.paid_keys['w_a:2026-W49'] = { run_id: run.id, signature: SIG_A };
  return store;
}

test('payslip for a paid worker carries amounts, hash, canonical text and links', () => {
  const p = payslipFor(paidStore(), 'w_a', '2026-W49');
  assert.deepEqual(
    [p.gross_pence, p.cis_pct, p.cis_pence, p.net_pence, p.usdc],
    [86900, 20, 17380, 69520, '6.952000'],
  );
  assert.equal(p.status, 'confirmed'); // not upgraded to finalized
  assert.equal(p.hash, GOLDEN_HASH);
  assert.equal(p.canonical, GOLDEN_CANONICAL);
  assert.equal(p.explorer, `https://explorer.solana.com/tx/${SIG_A}?cluster=devnet`);
  assert.equal(p.reserve_signature, SIG_R);
  assert.equal(p.days.length, 5);
  assert.equal(p.days[0]?.site, 'Leeds site 01');
});

test('payslip shows rejected days with the reason', () => {
  const store = paidStore();
  store.paid_keys['w_b:2026-W49'] = { run_id: 'run_2026-W49_1', signature: SIG_A };
  store.payruns[0]!.lines[1]!.status = 'confirmed';
  store.payruns[0]!.lines[1]!.signature = SIG_A;
  const p = payslipFor(store, 'w_b', '2026-W49');
  const rejected = p.days.find((d) => d.status === 'rejected');
  assert.equal(rejected?.reject_reason, 'not on site');
  assert.equal(p.days.length, 5);
});

test('payslip refuses unpaid workers and changed entries', () => {
  assert.throws(() => payslipFor(paidStore(), 'w_b', '2026-W49'), { code: 'NOT_PAID' });
  assert.throws(() => payslipFor(paidStore(), 'w_x', '2026-W49'), { code: 'NOT_FOUND' });
  const store = paidStore();
  store.entries[0]!.minutes = 999;
  assert.throws(() => payslipFor(store, 'w_a', '2026-W49'), { code: 'HASH_MISMATCH' });
});
