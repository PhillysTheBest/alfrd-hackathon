// A second worker with a CIS deduction, on 30% (unregistered), as `npm run alfrd:seed -- --file
// demo/seed-data-w50.json <A> <B> --with-c <C>` builds it: Worker A (20%), Worker B (0%) and
// Worker C (30%, £17.50/h) all in 2026-W50. The golden W49 run (golden.test.ts) is untouched.
// Expected amounts are written out by hand from CONTRACT §3, not recomputed with calc.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { units } from '../../src/payments/values.ts';
import { calcPayRun } from '../../app/core/calc.ts';
import { canonicalText, timesheetHash } from '../../app/core/hash.ts';
import { payslipFor } from '../../app/core/payslip.ts';
import { settleRun } from '../../app/core/runs.ts';
import { decideEntry } from '../../app/core/store.ts';
import { CIS_PCT, type Store } from '../../app/core/types.ts';
import { seedStore, withWorkerC } from '../../app/seed-store.ts';

const A = 'So11111111111111111111111111111111111111112';
const B = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const C = 'Vote111111111111111111111111111111111111111';
const RESERVE = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const PERIOD = '2026-W50';
const W50_FILE = new URL('../../demo/seed-data-w50.json', import.meta.url);

/** The seeded W50 store with Worker C, decided as on screen: all approved except e_b_4. */
function w50Store(): Store {
  const data = withWorkerC(JSON.parse(readFileSync(W50_FILE, 'utf8')), C);
  const store = seedStore(data, [A, B]);
  const at = new Date('2026-12-12T12:00:00Z');
  for (const e of store.entries)
    decideEntry(
      store,
      e.id,
      e.id === 'e_b_4' ? { status: 'rejected', reason: 'not on site' } : { status: 'approved' },
      'Site Manager',
      at,
    );
  return store;
}

// Worker C: 08:00 to 16:15 less a 30 min break = 465 min a day, × 5 days = 2325 min.
//   gross = floor(2325 × 1750 / 60) = floor(67812.5) = 67812
//   cis   = floor(67812 × 30 / 100) = floor(20343.6) = 20343   (floor, not 20344)
//   net   = 67812 − 20343 = 47469
// Worker A: 480 + 510 + 480 + 450 + 450 = 2370 min; gross = 2370 × 2200 / 60 = 86900;
//   cis = 86900 × 20 / 100 = 17380; net = 69520.
// Worker B: 4 approved days × 18000 = 72000, 0% CIS.
const LINE_A = ['w_a', 2370, 5, 2200, 86900, 20, 17380, 69520, '6.952000'];
const LINE_B = ['w_b', 0, 4, 18000, 72000, 0, 0, 72000, '7.200000'];
const LINE_C = ['w_c', 2325, 5, 1750, 67812, 30, 20343, 47469, '4.746900'];
// Totals: gross 86900 + 72000 + 67812 = 226712; cis 17380 + 0 + 20343 = 37723;
//   net 69520 + 72000 + 47469 = 188989.
const TOTALS = { gross_pence: 226712, cis_pence: 37723, net_pence: 188989 };

const W50_CANONICAL = `ALFRD-PAYRUN-v1
period=2026-W50
entry|e_a_1|w_a|2026-12-07|site_leeds_01|480|hourly|2200|20
entry|e_a_2|w_a|2026-12-08|site_leeds_01|510|hourly|2200|20
entry|e_a_3|w_a|2026-12-09|site_leeds_01|480|hourly|2200|20
entry|e_a_4|w_a|2026-12-10|site_leeds_01|450|hourly|2200|20
entry|e_a_5|w_a|2026-12-11|site_leeds_01|450|hourly|2200|20
entry|e_b_1|w_b|2026-12-07|site_leeds_01|0|day|18000|0
entry|e_b_2|w_b|2026-12-08|site_leeds_01|0|day|18000|0
entry|e_b_3|w_b|2026-12-09|site_leeds_01|0|day|18000|0
entry|e_b_5|w_b|2026-12-11|site_leeds_01|0|day|18000|0
entry|e_c_1|w_c|2026-12-07|site_leeds_01|465|hourly|1750|30
entry|e_c_2|w_c|2026-12-08|site_leeds_01|465|hourly|1750|30
entry|e_c_3|w_c|2026-12-09|site_leeds_01|465|hourly|1750|30
entry|e_c_4|w_c|2026-12-10|site_leeds_01|465|hourly|1750|30
entry|e_c_5|w_c|2026-12-11|site_leeds_01|465|hourly|1750|30
pay|w_a|86900|17380|69520
pay|w_b|72000|0|72000
pay|w_c|67812|20343|47469
reserve|37723
`;

describe('30% CIS Worker C (seed --with-c, 2026-W50)', () => {
  test('cis_status maps to rate: gross 0, registered 20, unregistered 30', () => {
    assert.deepEqual(CIS_PCT, { gross: 0, registered: 20, unregistered: 30 });
    const c = w50Store().workers.find((w) => w.id === 'w_c');
    assert.deepEqual(
      [c?.wallet, c?.rate_type, c?.rate_pence, c?.cis_status],
      [C, 'hourly', 1750, 'unregistered'],
    );
  });

  test('30% deduction floors on whole pence and net is gross minus CIS', () => {
    const c = calcPayRun(w50Store(), PERIOD, RESERVE).lines.find((l) => l.worker_id === 'w_c')!;
    assert.deepEqual(
      [c.minutes, c.days, c.gross_pence, c.cis_pct, c.cis_pence, c.net_pence, c.usdc],
      [2325, 5, 67812, 30, 20343, 47469, '4.746900'],
    );
    assert.equal(c.net_pence, c.gross_pence - c.cis_pence);
    assert.deepEqual(c.entry_ids, ['e_c_1', 'e_c_2', 'e_c_3', 'e_c_4', 'e_c_5']);
    assert.equal(c.wallet, C);
    assert.equal(c.reference, 'w_c-2026-W50');
  });

  test('each worker is charged at their own rate; reserve is the sum of deductions', () => {
    const store = w50Store();
    const run = calcPayRun(store, PERIOD, RESERVE);
    const rate = (id: string) => store.workers.find((w) => w.id === id)!.rate_pence;
    assert.deepEqual(
      run.lines.map((l) => [
        l.worker_id,
        l.minutes,
        l.days,
        rate(l.worker_id),
        l.gross_pence,
        l.cis_pct,
        l.cis_pence,
        l.net_pence,
        l.usdc,
      ]),
      [LINE_A, LINE_B, LINE_C],
    );
    assert.deepEqual(run.totals, TOTALS);
    // Reserve = 17380 (A) + 0 (B) + 20343 (C) = 37723 p = 3.772300 test USDC.
    assert.equal(run.reserve.usdc, '3.772300');
    assert.equal(run.reserve.wallet, RESERVE);
  });

  test('base units are pence × 100 as bigint via units(); net + reserve = gross', () => {
    const run = calcPayRun(w50Store(), PERIOD, RESERVE);
    // 69520 × 100, 72000 × 100, 47469 × 100.
    assert.deepEqual(
      run.lines.map((l) => units(l.usdc)),
      [6_952_000n, 7_200_000n, 4_746_900n],
    );
    for (const l of run.lines) assert.equal(units(l.usdc), BigInt(l.net_pence) * 100n);
    assert.equal(units(run.reserve.usdc), 3_772_300n); // 37723 × 100
    const out = run.lines.reduce((s, l) => s + units(l.usdc), units(run.reserve.usdc));
    // 6952000 + 7200000 + 4746900 + 3772300 = 22671200 = 226712 p gross × 100.
    assert.equal(out, 22_671_200n);
  });

  test('the hash covers all three workers and changes when Worker C’s minutes change', () => {
    const store = w50Store();
    const run = calcPayRun(store, PERIOD, RESERVE);
    assert.equal(canonicalText(store, run), W50_CANONICAL);
    assert.equal(run.hash, timesheetHash(W50_CANONICAL));
    assert.equal(run.reserve.reference, `cis-2026-W50-${run.hash}`);

    store.entries.find((e) => e.id === 'e_c_3')!.minutes = 464;
    const changed = calcPayRun(store, PERIOD, RESERVE);
    assert.notEqual(changed.hash, run.hash);
    // 2324 × 1750 / 60 = 67783.3 → 67783; × 30 / 100 = 20334.9 → 20334; net 47449.
    const c = changed.lines.find((l) => l.worker_id === 'w_c')!;
    assert.deepEqual([c.gross_pence, c.cis_pence, c.net_pence], [67783, 20334, 47449]);
  });

  test('Worker C’s payslip reads back 30% and the run hash', () => {
    const store = w50Store();
    const calc = calcPayRun(store, PERIOD, RESERVE);
    const sig = (c: string) => '1'.repeat(63) + c; // MOCK signatures, well-formed base58
    const paid = settleRun(
      store,
      {
        ...calc,
        id: 'run_2026-W50_1',
        status: 'pending',
        created_at: '2026-12-12T12:00:00.000Z',
        lines: calc.lines.map((l, i) => ({
          ...l,
          status: 'confirmed' as const,
          signature: sig('ABC'[i]!),
        })),
        reserve: { ...calc.reserve, status: 'confirmed' as const, signature: sig('D') },
      },
      new Date('2026-12-12T12:00:00.000Z'),
    );
    assert.equal(paid.status, 'paid');
    const slip = payslipFor(store, 'w_c', PERIOD);
    assert.deepEqual(
      [slip.worker.cis_status, slip.gross_pence, slip.cis_pct, slip.cis_pence, slip.net_pence],
      ['unregistered', 67812, 30, 20343, 47469],
    );
    assert.deepEqual([slip.usdc, slip.status, slip.signature], ['4.746900', 'confirmed', sig('C')]);
    assert.equal(slip.hash, calc.hash);
    assert.equal(slip.canonical, W50_CANONICAL);
    assert.equal(slip.reserve_signature, sig('D'));
    assert.deepEqual(
      slip.days.map((d) => [d.date, d.minutes, d.status]),
      [
        ['2026-12-07', 465, 'approved'],
        ['2026-12-08', 465, 'approved'],
        ['2026-12-09', 465, 'approved'],
        ['2026-12-10', 465, 'approved'],
        ['2026-12-11', 465, 'approved'],
      ],
    );
    const slipA = payslipFor(store, 'w_a', PERIOD);
    assert.deepEqual([slipA.cis_pct, slipA.cis_pence], [20, 17380]);
  });
});
