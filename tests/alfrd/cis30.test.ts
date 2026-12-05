// CONTRACT §5b: a second worker with a CIS deduction, on 30% (unregistered), next to Worker A on
// 20%. Week 2026-W51, separate from the golden W49 run (golden.test.ts), which does not change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { units } from '../../src/payments/values.ts';
import { calcPayRun } from '../../app/core/calc.ts';
import { canonicalText, timesheetHash } from '../../app/core/hash.ts';
import { payslipFor } from '../../app/core/payslip.ts';
import { settleRun } from '../../app/core/runs.ts';
import { decideEntry } from '../../app/core/store.ts';
import { CIS_PCT } from '../../app/core/types.ts';
import { seedStore } from '../../app/seed-store.ts';
import {
  RESERVE,
  W51_CANONICAL,
  W51_HASH,
  WALLET_A,
  WALLET_B,
  WALLET_C,
  w51Store,
} from './fixtures.ts';

const PERIOD = '2026-W51';

test('unregistered maps to 30%', () => {
  assert.equal(CIS_PCT.unregistered, 30);
});

test('30% worker: deduction floors on whole pence, net is gross minus CIS', () => {
  const run = calcPayRun(w51Store(), PERIOD, RESERVE);
  const c = run.lines.find((l) => l.worker_id === 'w_c');
  // 1890 min × 1975 / 60 = 62212.5 → 62212; 62212 × 30 / 100 = 18663.6 → 18663 (floor, not 18664).
  assert.deepEqual(
    [c?.minutes, c?.days, c?.gross_pence, c?.cis_pct, c?.cis_pence, c?.net_pence, c?.usdc],
    [1890, 4, 62212, 30, 18663, 43549, '4.354900'],
  );
  assert.equal(c!.cis_pence, Math.floor((c!.gross_pence * 30) / 100));
  assert.equal(c!.net_pence, c!.gross_pence - c!.cis_pence);
  assert.ok(!c?.entry_ids.includes('e_c_5')); // rejected day not paid
  assert.equal(c?.reference, 'w_c-2026-W51');
});

test('each worker is deducted at their own rate; reserve is the sum of both deductions', () => {
  const run = calcPayRun(w51Store(), PERIOD, RESERVE);
  assert.deepEqual(
    run.lines.map((l) => [l.worker_id, l.gross_pence, l.cis_pct, l.cis_pence, l.net_pence, l.usdc]),
    [
      ['w_a', 86900, 20, 17380, 69520, '6.952000'],
      ['w_b', 72000, 0, 0, 72000, '7.200000'],
      ['w_c', 62212, 30, 18663, 43549, '4.354900'],
    ],
  );
  assert.deepEqual(run.totals, { gross_pence: 221112, cis_pence: 36043, net_pence: 185069 });
  assert.equal(run.totals.cis_pence, 17380 + 18663);
  assert.equal(run.reserve.usdc, '3.604300');
  assert.equal(run.reserve.wallet, RESERVE);
});

test('USDC at demo scale: base units are pence × 100 as bigint, total out is 22.111200', () => {
  const run = calcPayRun(w51Store(), PERIOD, RESERVE);
  for (const l of run.lines) assert.equal(units(l.usdc), BigInt(l.net_pence) * 100n);
  const reserveBase = units(run.reserve.usdc);
  assert.equal(reserveBase, 3_604_300n);
  const totalBase = run.lines.reduce((s, l) => s + units(l.usdc), reserveBase);
  assert.equal(totalBase, 22_111_200n);
  assert.equal(totalBase, BigInt(run.totals.gross_pence) * 100n); // net + reserve = gross
});

test('hash covers both CIS workers: canonical text and hash match §5b', () => {
  const store = w51Store();
  const run = calcPayRun(store, PERIOD, RESERVE);
  assert.equal(canonicalText(store, run), W51_CANONICAL);
  assert.equal(timesheetHash(W51_CANONICAL), W51_HASH);
  assert.equal(run.hash, W51_HASH);
  assert.equal(run.reserve.reference, `cis-2026-W51-${W51_HASH}`);
  assert.match(W51_CANONICAL, /\|hourly\|2200\|20\n/);
  assert.match(W51_CANONICAL, /\|hourly\|1975\|30\n/);
  assert.match(W51_CANONICAL, /^pay\|w_c\|62212\|18663\|43549$/m);
  // Changing the 30% worker's hours changes the hash.
  store.entries.find((e) => e.id === 'e_c_1')!.minutes = 479;
  assert.notEqual(calcPayRun(store, PERIOD, RESERVE).hash, W51_HASH);
});

test('payslip for the 30% worker reads back the 30% line and the W51 hash', () => {
  const store = w51Store();
  const calc = calcPayRun(store, PERIOD, RESERVE);
  const sig = (c: string) => '1'.repeat(63) + c; // MOCK signatures, well-formed base58
  const paid = settleRun(
    store,
    {
      ...calc,
      id: 'run_2026-W51_1',
      status: 'pending',
      created_at: '2026-12-19T12:00:00.000Z',
      lines: calc.lines.map((l, i) => ({
        ...l,
        status: 'confirmed' as const,
        signature: sig('ABC'[i]!),
      })),
      reserve: { ...calc.reserve, status: 'confirmed' as const, signature: sig('D') },
    },
    new Date('2026-12-19T12:00:00.000Z'),
  );
  assert.equal(paid.status, 'paid');
  const slip = payslipFor(store, 'w_c', PERIOD);
  assert.equal(slip.worker.cis_status, 'unregistered');
  assert.deepEqual(
    [slip.gross_pence, slip.cis_pct, slip.cis_pence, slip.net_pence, slip.usdc, slip.status],
    [62212, 30, 18663, 43549, '4.354900', 'confirmed'],
  );
  assert.equal(slip.hash, W51_HASH);
  assert.equal(slip.canonical, W51_CANONICAL);
  assert.equal(slip.reserve_signature, sig('D'));
  assert.equal(slip.days.length, 5);
  assert.equal(slip.days.find((d) => d.date === '2026-12-18')?.reject_reason, 'not on site');
  const slipA = payslipFor(store, 'w_a', PERIOD);
  assert.deepEqual([slipA.cis_pct, slipA.cis_pence], [20, 17380]);
});

test('seed data with an unregistered worker loads through seedStore and pays at 30%', () => {
  const w51 = w51Store();
  const data = {
    workers: w51.workers,
    sites: w51.sites,
    entries: w51.entries.map(({ id, worker_id, date, site_id, task, time_in, time_out }) => ({
      id,
      worker_id,
      date,
      site_id,
      task,
      time_in,
      time_out,
      break_minutes: 30,
    })),
  };
  const store = seedStore(data, [WALLET_A, WALLET_B, WALLET_C]);
  assert.equal(store.workers[2]?.cis_status, 'unregistered');
  for (const e of w51.entries)
    decideEntry(
      store,
      e.id,
      e.status === 'rejected'
        ? { status: 'rejected', reason: e.reject_reason! }
        : { status: 'approved' },
      'Site Manager',
      new Date('2026-12-19T10:00:00.000Z'),
    );
  const run = calcPayRun(store, PERIOD, RESERVE);
  assert.equal(run.hash, W51_HASH);
  assert.equal(run.lines[2]?.wallet, WALLET_C);
});
