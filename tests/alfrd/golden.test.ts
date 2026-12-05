// CONTRACT §5. Must stay green.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcPayRun } from '../../app/core/calc.ts';
import { canonicalText, references, timesheetHash } from '../../app/core/hash.ts';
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
