// app/seed-store.ts: seed data → a fresh store. Pure; nothing touches data/.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { calcPayRun } from '../../app/core/calc.ts';
import { decideEntry } from '../../app/core/store.ts';
import { isoWeek } from '../../app/core/time.ts';
import type { Store } from '../../app/core/types.ts';
import { goldenSeed, seedStore } from '../../app/seed-store.ts';

const A = 'So11111111111111111111111111111111111111112';
const B = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const RESERVE = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const GOLDEN_HASH = '1ae16ddf8df1d02a54d948544711b894c5fc3866deb4b8046582e56f35ace543';

describe('seedStore', () => {
  test('the built-in week is CONTRACT §5 and pays to the golden hash', () => {
    const store = seedStore(goldenSeed(A, B));
    assert.deepEqual(
      store.entries.map((e) => [e.id, e.minutes, e.status]),
      [
        ['e_a_1', 480, 'submitted'],
        ['e_a_2', 510, 'submitted'],
        ['e_a_3', 480, 'submitted'],
        ['e_a_4', 450, 'submitted'],
        ['e_a_5', 450, 'submitted'],
        ['e_b_1', 450, 'submitted'],
        ['e_b_2', 450, 'submitted'],
        ['e_b_3', 450, 'submitted'],
        ['e_b_4', 450, 'submitted'],
        ['e_b_5', 450, 'submitted'],
      ],
    );
    assert.deepEqual(store.payruns, []);
    assert.deepEqual(store.paid_keys, {});
    const at = new Date('2026-12-05T12:00:00Z');
    for (const e of store.entries)
      decideEntry(
        store,
        e.id,
        e.id === 'e_b_4' ? { status: 'rejected', reason: 'not on site' } : { status: 'approved' },
        'Site Manager',
        at,
      );
    assert.equal(calcPayRun(store, '2026-W49', RESERVE).hash, GOLDEN_HASH);
  });

  test('a JSON file round-trips, ids are checked, and wallets on the command line win', () => {
    const data = JSON.parse(JSON.stringify(goldenSeed(A, B)));
    data.entries[0].id = 'e_a_1';
    const store = seedStore(data, [B, A]);
    assert.deepEqual(
      store.workers.map((w) => w.wallet),
      [B, A],
    );
    data.entries[1].id = 'e_a_9';
    assert.throws(() => seedStore(data), /entries\[1\]\.id is e_a_9, but core numbers it e_a_2/);
  });

  test('bad seed data is refused with the place it went wrong', () => {
    const bad = (edit: (d: any) => void, msg: RegExp) => {
      const d = JSON.parse(JSON.stringify(goldenSeed(A, B)));
      edit(d);
      assert.throws(() => seedStore(d), msg);
    };
    bad(
      (d) => (d.workers[0].wallet = 'not-a-wallet'),
      /w_a\.wallet must be a Solana public address/,
    );
    bad((d) => (d.workers[1].rate_pence = 180.5), /w_b\.rate_pence/);
    bad((d) => (d.workers[1].cis_status = 'none'), /w_b\.cis_status/);
    bad((d) => d.workers.push({ ...d.workers[0] }), /worker ids must be unique/);
    bad((d) => (d.entries[2].time_out = '07:00'), /entries\[2\]: time_out must be after time_in/);
    bad((d) => (d.entries[2].worker_id = 'w_z'), /entries\[2\]: No worker w_z/);
    bad((d) => (d.entries[6].date = d.entries[5].date), /entries\[6\]: w_b already has an entry/);
    bad((d) => delete d.sites, /sites must be an array/);
    assert.throws(() => seedStore(goldenSeed(A, B), [A, B, A]), /3 wallets given for 2 workers/);
  });
});

// demo/seed-data.json and demo/seed-data-w50.json, as `npm run alfrd:seed` reads them.
describe('demo seed files', () => {
  const file = (name: string): unknown =>
    JSON.parse(readFileSync(new URL(`../../demo/${name}`, import.meta.url), 'utf8'));
  // CONTRACT §5: the manager approves every entry but e_b_4, which is rejected.
  const decide = (store: Store) => {
    const at = new Date('2026-12-12T12:00:00Z');
    for (const e of store.entries)
      decideEntry(
        store,
        e.id,
        e.id === 'e_b_4' ? { status: 'rejected', reason: 'not on site' } : { status: 'approved' },
        'Site Manager',
        at,
      );
  };
  const amounts = (run: ReturnType<typeof calcPayRun>) => ({
    lines: run.lines.map((l) => [l.worker_id, l.gross_pence, l.cis_pence, l.net_pence, l.usdc]),
    totals: run.totals,
    reserve: run.reserve.usdc,
  });
  const GOLDEN_AMOUNTS = {
    lines: [
      ['w_a', 86900, 17380, 69520, '6.952000'],
      ['w_b', 72000, 0, 72000, '7.200000'],
    ],
    totals: { gross_pence: 158900, cis_pence: 17380, net_pence: 141520 },
    reserve: '1.738000',
  };

  test('seed-data.json is the CONTRACT §5 week and pays to the golden numbers and hash', () => {
    const data = file('seed-data.json');
    assert.deepEqual(
      seedStore(data, [A, B]),
      seedStore(goldenSeed(A, B)),
      'same store as the built-in week',
    );
    const store = seedStore(data, [A, B]);
    decide(store);
    const run = calcPayRun(store, '2026-W49', RESERVE);
    assert.deepEqual(amounts(run), GOLDEN_AMOUNTS);
    assert.equal(run.hash, GOLDEN_HASH);
    assert.equal(run.payout_reference, 'payrun-2026-W49');
    assert.equal(run.reserve.reference, `cis-2026-W49-${GOLDEN_HASH}`);
    assert.deepEqual(
      run.lines.map((l) => l.entry_ids),
      [
        ['e_a_1', 'e_a_2', 'e_a_3', 'e_a_4', 'e_a_5'],
        ['e_b_1', 'e_b_2', 'e_b_3', 'e_b_5'],
      ],
    );
  });

  test('seed-data-w50.json is the same week one week later, with the same amounts', () => {
    const store = seedStore(file('seed-data-w50.json'), [A, B]);
    assert.deepEqual(
      store.entries.map((e) => [e.id, e.date, e.minutes, isoWeek(e.date)]),
      seedStore(goldenSeed(A, B)).entries.map((e) => {
        const d = new Date(Date.parse(`${e.date}T12:00:00Z`) + 7 * 86_400_000);
        const date = d.toISOString().slice(0, 10);
        return [e.id, date, e.minutes, '2026-W50'];
      }),
    );
    decide(store);
    const run = calcPayRun(store, '2026-W50', RESERVE);
    assert.deepEqual(amounts(run), GOLDEN_AMOUNTS);
    assert.notEqual(run.hash, GOLDEN_HASH, 'a different week has a different hash');
    assert.equal(run.payout_reference, 'payrun-2026-W50');
    assert.equal(run.lines[0]!.reference, 'w_a-2026-W50');
  });

  test('the files hold no real wallet, so seeding needs the workers’ addresses', () => {
    for (const name of ['seed-data.json', 'seed-data-w50.json'])
      assert.throws(() => seedStore(file(name)), /w_a\.wallet must be a Solana public address/);
  });
});
