import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CIS_PCT, type Store } from '../../app/core/types.ts';

test('CIS_PCT matches CONTRACT §2', () => {
  assert.deepEqual(CIS_PCT, { gross: 0, registered: 20, unregistered: 30 });
  const empty: Store = { workers: [], sites: [], entries: [], payruns: [], paid_keys: {} };
  assert.equal(empty.payruns.length, 0);
});
