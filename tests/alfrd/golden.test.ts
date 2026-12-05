// CONTRACT §5. Must stay green.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcPayRun } from '../../app/core/calc.ts';
import { createEntry } from '../../app/core/entries.ts';
import { canonicalText, references, timesheetHash } from '../../app/core/hash.ts';
import { payslipFor } from '../../app/core/payslip.ts';
import { alreadyPaid, nextRunId, settleRun } from '../../app/core/runs.ts';
import { decideEntry } from '../../app/core/store.ts';
import { GOLDEN_CANONICAL, GOLDEN_HASH, RESERVE, goldenStore } from './fixtures.ts';

test('golden canonical text hashes to the contract value', () => {
  assert.equal(timesheetHash(GOLDEN_CANONICAL), GOLDEN_HASH);
});

test('golden pay run: pence, USDC strings, canonical text and hash', () => {
  const store = goldenStore();
  const run = calcPayRun(store, '2026-W49', RESERVE);
  const [a, b] = run.lines;
  assert.equal(run.lines.length, 2);
  assert.deepEqual(
    [
      a?.worker_id,
      a?.minutes,
      a?.days,
      a?.gross_pence,
      a?.cis_pct,
      a?.cis_pence,
      a?.net_pence,
      a?.usdc,
    ],
    ['w_a', 2370, 5, 86900, 20, 17380, 69520, '6.952000'],
  );
  assert.deepEqual(
    [
      b?.worker_id,
      b?.minutes,
      b?.days,
      b?.gross_pence,
      b?.cis_pct,
      b?.cis_pence,
      b?.net_pence,
      b?.usdc,
    ],
    ['w_b', 0, 4, 72000, 0, 0, 72000, '7.200000'],
  );
  assert.deepEqual(run.totals, { gross_pence: 158900, cis_pence: 17380, net_pence: 141520 });
  assert.equal(run.reserve.usdc, '1.738000');
  assert.equal(run.reserve.wallet, RESERVE);
  assert.ok(!b?.entry_ids.includes('e_b_4'));
  assert.equal(canonicalText(store, run), GOLDEN_CANONICAL);
  assert.ok(!GOLDEN_CANONICAL.includes('e_b_4'));
  assert.equal(run.hash, GOLDEN_HASH);
});

test('golden references', () => {
  const run = calcPayRun(goldenStore(), '2026-W49', RESERVE);
  const refs = references('2026-W49', GOLDEN_HASH);
  assert.equal(refs.payout, 'payrun-2026-W49');
  assert.equal(refs.worker('w_a'), 'w_a-2026-W49');
  assert.equal(refs.reserve, `cis-2026-W49-${GOLDEN_HASH}`);
  assert.equal(refs.reserve.length, 77);
  assert.equal(run.payout_reference, refs.payout);
  assert.equal(run.lines[0]?.reference, 'w_a-2026-W49');
  assert.equal(run.reserve.reference, refs.reserve);
  for (const r of [refs.payout, refs.worker('w_b'), refs.reserve])
    assert.match(r, /^[A-Za-z0-9_-]{1,100}$/);
});

// The same week driven end to end through core: createEntry → decideEntry → calcPayRun (preview)
// → MOCK pay legs → settleRun → payslipFor. Ids, minutes, amounts and hash must all come out golden.
test('golden week end to end: create, decide, preview, settle, payslip', () => {
  const golden = goldenStore();
  const store = { ...golden, entries: [], payruns: [], paid_keys: {} } as typeof golden;
  const now = new Date('2026-12-05T10:00:00.000Z');

  for (const e of golden.entries) {
    const made = createEntry(store, {
      worker_id: e.worker_id,
      date: e.date,
      site_id: e.site_id,
      task: e.task,
      time_in: e.time_in,
      time_out: e.time_out,
      break_minutes: e.break_minutes,
    });
    assert.deepEqual([made.id, made.minutes, made.status], [e.id, e.minutes, 'submitted']);
  }
  // Nothing approved yet: nothing to preview.
  assert.throws(() => calcPayRun(store, '2026-W49', RESERVE), { code: 'NOTHING_APPROVED' });

  for (const e of golden.entries)
    decideEntry(
      store,
      e.id,
      e.status === 'rejected'
        ? { status: 'rejected', reason: e.reject_reason! }
        : { status: 'approved' },
      'Site Manager',
      now,
    );
  assert.deepEqual(store.entries, golden.entries);

  // Preview (§8 step 2-4): a draft run with the golden amounts, hash and references.
  const calc = calcPayRun(store, '2026-W49', RESERVE);
  const run = {
    ...calc,
    id: nextRunId(store, '2026-W49'),
    status: 'draft' as const,
    created_at: now.toISOString(),
  };
  assert.equal(run.id, 'run_2026-W49_1');
  assert.equal(run.hash, GOLDEN_HASH);
  assert.equal(canonicalText(store, run), GOLDEN_CANONICAL);
  assert.deepEqual(
    run.lines.map((l) => [l.worker_id, l.net_pence, l.usdc, l.reference]),
    [
      ['w_a', 69520, '6.952000', 'w_a-2026-W49'],
      ['w_b', 72000, '7.200000', 'w_b-2026-W49'],
    ],
  );
  assert.equal(run.reserve.reference, `cis-2026-W49-${GOLDEN_HASH}`);
  assert.equal(alreadyPaid(store, '2026-W49', ['w_a', 'w_b']), null);

  // MOCK provider: legs processing → still pending, no paid_keys.
  const sig = (c: string) => '1'.repeat(63) + c; // well-formed base58, opens nothing (as app/mock-pay.ts)
  const pending = settleRun(store, {
    ...run,
    status: 'pending',
    lines: run.lines.map((l) => ({ ...l, status: 'processing' as const })),
    reserve: { ...run.reserve, status: 'processing' as const },
  });
  assert.equal(pending.status, 'pending');
  assert.deepEqual(store.paid_keys, {});

  // MOCK provider: every leg confirmed → paid, paid_keys written, week closed.
  const paid = settleRun(
    store,
    {
      ...pending,
      lines: pending.lines.map((l, i) => ({
        ...l,
        status: 'confirmed' as const,
        signature: sig('AB'[i]!),
      })),
      reserve: { ...pending.reserve, status: 'confirmed' as const, signature: sig('C') },
    },
    now,
  );
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paid_at, now.toISOString());
  assert.deepEqual(alreadyPaid(store, '2026-W49', ['w_a', 'w_b']), [
    { worker_id: 'w_a', run_id: 'run_2026-W49_1', signature: sig('A') },
    { worker_id: 'w_b', run_id: 'run_2026-W49_1', signature: sig('B') },
  ]);
  // A late entry for the paid week can be logged but not approved, and it doesn't change the paid hash.
  const late = createEntry(store, {
    worker_id: 'w_b',
    date: '2026-12-03',
    site_id: 'site_leeds_01',
    task: 'Blockwork',
    time_in: '08:00',
    time_out: '16:00',
    break_minutes: 30,
  });
  assert.throws(() => decideEntry(store, late.id, { status: 'approved' }, 'Site Manager', now), {
    code: 'ALREADY_PAID',
  });

  // Payslips read back from the store, status exactly as reported, hash still golden.
  const slipA = payslipFor(store, 'w_a', '2026-W49');
  assert.deepEqual(
    [slipA.gross_pence, slipA.cis_pence, slipA.net_pence, slipA.usdc, slipA.status],
    [86900, 17380, 69520, '6.952000', 'confirmed'],
  );
  assert.equal(slipA.hash, GOLDEN_HASH);
  assert.equal(slipA.reserve_signature, sig('C'));
  const slipB = payslipFor(store, 'w_b', '2026-W49');
  assert.equal(slipB.net_pence, 72000);
  assert.equal(slipB.days.find((d) => d.date === '2026-12-03')?.reject_reason, 'not on site');
});
