// `node app/seed.ts --with-c <wallet>`: Worker C on 30% CIS goes in 2026-W50 (or the --file's
// week), and the golden 2026-W49 run is unchanged. Each test seeds a temp ALFRD_DATA_DIR.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { calcPayRun } from '../../app/core/calc.ts';
import { decideEntry, load } from '../../app/core/store.ts';
import { isoWeek } from '../../app/core/time.ts';
import type { Store } from '../../app/core/types.ts';
import { goldenSeed, withWorkerC } from '../../app/seed-store.ts';

const A = 'So11111111111111111111111111111111111111112';
const B = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const C = 'Vote111111111111111111111111111111111111111';
const RESERVE = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const GOLDEN_HASH = '1ae16ddf8df1d02a54d948544711b894c5fc3866deb4b8046582e56f35ace543';
const SEED = fileURLToPath(new URL('../../app/seed.ts', import.meta.url));
const W50_FILE = fileURLToPath(new URL('../../demo/seed-data-w50.json', import.meta.url));

/** Runs the seed script (no .env) against a fresh temp dir; returns the result and the dir. */
function seed(args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'alfrd-seed-c-'));
  const r = spawnSync(process.execPath, [SEED, ...args], {
    env: { ...process.env, ALFRD_DATA_DIR: dir },
    encoding: 'utf8',
  });
  return { ...r, dir };
}

/** CONTRACT §5 decisions: everything approved except e_b_4 ("not on site"). */
function decide(store: Store) {
  const at = new Date('2026-12-12T12:00:00Z');
  for (const e of store.entries)
    decideEntry(
      store,
      e.id,
      e.id === 'e_b_4' ? { status: 'rejected', reason: 'not on site' } : { status: 'approved' },
      'Site Manager',
      at,
    );
}

const amounts = (run: ReturnType<typeof calcPayRun>) =>
  run.lines.map((l) => [l.worker_id, l.cis_pct, l.gross_pence, l.cis_pence, l.net_pence, l.usdc]);

// Worker C: 5 days × 465 min at 1750 p/h. Core floors gross (67812.5 → 67812) and CIS
// (30% of 67812 = 20343.6 → 20343), CONTRACT §3.
const C_LINE = ['w_c', 30, 67812, 20343, 47469, '4.746900'];
const A_LINE = ['w_a', 20, 86900, 17380, 69520, '6.952000'];
const B_LINE = ['w_b', 0, 72000, 0, 72000, '7.200000'];

describe('seed --with-c', () => {
  test('default data: W49 stays golden, C is paid in W50 at 30% and fills the reserve', (t) => {
    const r = seed([A, B, '--with-c', C]);
    t.after(() => rmSync(r.dir, { recursive: true, force: true }));
    assert.equal(r.status, 0, r.stderr);
    const store = load(r.dir);
    assert.deepEqual(
      store.workers.map((w) => [w.id, w.name, w.wallet, w.rate_type, w.cis_status]),
      [
        ['w_a', 'Worker A', A, 'hourly', 'registered'],
        ['w_b', 'Worker B', B, 'day', 'gross'],
        ['w_c', 'Worker C', C, 'hourly', 'unregistered'],
      ],
    );
    const cEntries = store.entries.filter((e) => e.worker_id === 'w_c');
    assert.deepEqual(
      cEntries.map((e) => [e.id, e.date, e.status, isoWeek(e.date)]),
      [
        ['e_c_1', '2026-12-07', 'submitted', '2026-W50'],
        ['e_c_2', '2026-12-08', 'submitted', '2026-W50'],
        ['e_c_3', '2026-12-09', 'submitted', '2026-W50'],
        ['e_c_4', '2026-12-10', 'submitted', '2026-W50'],
        ['e_c_5', '2026-12-11', 'submitted', '2026-W50'],
      ],
    );
    assert.equal(store.entries.filter((e) => isoWeek(e.date) === '2026-W49').length, 10);

    decide(store);
    const w49 = calcPayRun(store, '2026-W49', RESERVE);
    assert.equal(w49.hash, GOLDEN_HASH);
    assert.deepEqual(amounts(w49), [A_LINE, B_LINE]);
    assert.equal(w49.totals.net_pence + w49.totals.cis_pence, 158900, '15.89 test USDC');

    const w50 = calcPayRun(store, '2026-W50', RESERVE);
    assert.deepEqual(amounts(w50), [C_LINE]);
    assert.equal(w50.totals.cis_pence, 20343);
    assert.equal(w50.reserve.usdc, '2.034300');
    assert.notEqual(w50.hash, GOLDEN_HASH);
  });

  test('--file demo/seed-data-w50.json: C joins that week and the reserve adds C to A', (t) => {
    const r = seed(['--file', W50_FILE, A, B, '--with-c', C]);
    t.after(() => rmSync(r.dir, { recursive: true, force: true }));
    assert.equal(r.status, 0, r.stderr);
    const store = load(r.dir);
    assert.ok(store.entries.every((e) => isoWeek(e.date) === '2026-W50'));
    decide(store);
    assert.throws(() => calcPayRun(store, '2026-W49', RESERVE), /No approved hours in 2026-W49/);
    const w50 = calcPayRun(store, '2026-W50', RESERVE);
    assert.deepEqual(amounts(w50), [A_LINE, B_LINE, C_LINE]);
    assert.equal(w50.totals.cis_pence, 17380 + 20343);
    assert.equal(w50.reserve.usdc, '3.772300');
  });

  test('a bad or missing C wallet is refused and nothing is written', (t) => {
    for (const args of [
      [A, B, '--with-c', 'not-a-wallet'],
      [A, B, '--with-c'],
      [A, B, '--with-c', '--force'],
    ]) {
      const r = seed(args);
      t.after(() => rmSync(r.dir, { recursive: true, force: true }));
      assert.notEqual(r.status, 0, `seed ${args.join(' ')} should fail`);
      assert.match(r.stderr + r.stdout, /w_c\.wallet must be a Solana public address|Usage:/);
      assert.equal(existsSync(join(r.dir, 'store.json')), false);
    }
  });

  test('withWorkerC leaves the input alone and refuses a second Worker C', () => {
    const golden = goldenSeed(A, B);
    const before = JSON.stringify(golden);
    const data = withWorkerC(golden, C);
    assert.equal(JSON.stringify(golden), before);
    assert.deepEqual(data.entries.slice(0, 10), golden.entries);
    assert.throws(() => withWorkerC(data, C), /w_c is already in the data/);
  });
});
