import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideEntry, load, paidKey, save } from '../../app/core/store.ts';
import { goldenStore } from './fixtures.ts';

test('load of a missing file is empty; save then load round-trips with no temp file left', () => {
  const dir = mkdtempSync(join(tmpdir(), 'alfrd-store-'));
  try {
    assert.deepEqual(load(dir).entries, []);
    const store = goldenStore();
    save(store, dir);
    assert.deepEqual(load(dir), store);
    assert.deepEqual(readdirSync(dir), ['store.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('decideEntry approves and rejects submitted entries only', () => {
  const store = goldenStore();
  store.entries[0]!.status = 'submitted';
  const now = new Date('2026-12-05T12:00:00Z');
  const e = decideEntry(store, 'e_a_1', { status: 'approved' }, 'Sam', now);
  assert.deepEqual([e.status, e.decided_by, e.decided_at], ['approved', 'Sam', now.toISOString()]);
  assert.throws(() => decideEntry(store, 'e_a_1', { status: 'approved' }, 'Sam'), {
    code: 'NOT_SUBMITTED',
  });
  store.entries[1]!.status = 'submitted';
  const r = decideEntry(store, 'e_a_2', { status: 'rejected', reason: 'not on site' }, 'Sam');
  assert.equal(r.reject_reason, 'not on site');
  assert.throws(() => decideEntry(store, 'nope', { status: 'approved' }, 'Sam'), {
    code: 'NOT_FOUND',
  });
});

test('approving in a week with any paid_keys entry throws ALREADY_PAID', () => {
  const store = goldenStore();
  store.entries[0]!.status = 'submitted';
  store.paid_keys[paidKey('w_b', '2026-W49')] = { run_id: 'run_2026-W49_1', signature: 'x' };
  assert.equal(paidKey('w_b', '2026-W49'), 'w_b:2026-W49');
  assert.throws(() => decideEntry(store, 'e_a_1', { status: 'approved' }, 'Sam'), {
    code: 'ALREADY_PAID',
  });
});
