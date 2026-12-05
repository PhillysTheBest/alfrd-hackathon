import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEntry, type NewEntry } from '../../app/core/entries.ts';
import { goldenStore } from './fixtures.ts';

const base: NewEntry = {
  worker_id: 'w_a',
  date: '2026-12-07',
  site_id: 'site_leeds_01',
  task: 'Blockwork, plot 14',
  time_in: '07:30',
  time_out: '16:00',
  break_minutes: 30,
};

test('createEntry adds a submitted entry with computed minutes and the next id', () => {
  const store = goldenStore();
  const e = createEntry(store, base);
  assert.deepEqual([e.id, e.minutes, e.status], ['e_a_6', 480, 'submitted']);
  assert.equal(store.entries.at(-1), e);
});

test('createEntry refuses bad input and duplicate days', () => {
  const store = goldenStore();
  assert.throws(() => createEntry(store, { ...base, time_out: '07:00' }), { code: 'BAD_TIME' });
  assert.throws(() => createEntry(store, { ...base, date: '2026-13-01' }), { code: 'BAD_DATE' });
  assert.throws(() => createEntry(store, { ...base, worker_id: 'w_x' }), { code: 'NOT_FOUND' });
  assert.throws(() => createEntry(store, { ...base, site_id: 'nope' }), { code: 'NOT_FOUND' });
  assert.throws(() => createEntry(store, { ...base, date: '2026-11-30' }), {
    code: 'DUPLICATE_DAY',
  });
  // A rejected day can be resubmitted.
  const e = createEntry(store, { ...base, worker_id: 'w_b', date: '2026-12-03' });
  assert.equal(e.id, 'e_b_6');
});
