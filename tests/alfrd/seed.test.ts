// app/seed-store.ts: seed data → a fresh store. Pure; nothing touches data/.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { calcPayRun } from '../../app/core/calc.ts';
import { decideEntry } from '../../app/core/store.ts';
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
