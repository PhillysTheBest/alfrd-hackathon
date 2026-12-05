import { test } from 'node:test';
import assert from 'node:assert/strict';
import { datesInWeek, isoWeek, minutesWorked } from '../../app/core/time.ts';

test('minutesWorked matches the golden entries', () => {
  assert.equal(minutesWorked('07:30', '16:00', 30), 480);
  assert.equal(minutesWorked('07:30', '16:30', 30), 510);
  assert.equal(minutesWorked('08:00', '16:00', 30), 450);
});

test('minutesWorked rejects bad times with BAD_TIME', () => {
  for (const [a, b, br] of [
    ['16:00', '07:30', 0],
    ['08:00', '08:00', 0],
    ['08:00', '09:00', 60],
    ['8:00', '16:00', 0],
    ['08:00', '24:00', 0],
    ['08:00', '16:00', -5],
  ] as const)
    assert.throws(() => minutesWorked(a, b, br), { code: 'BAD_TIME' });
});

test('isoWeek is ISO-8601 with a Monday start', () => {
  assert.equal(isoWeek('2026-11-30'), '2026-W49');
  assert.equal(isoWeek('2026-12-06'), '2026-W49');
  assert.equal(isoWeek('2026-12-07'), '2026-W50');
  assert.equal(isoWeek('2027-01-01'), '2026-W53'); // Friday, belongs to 2026's last week
  assert.equal(isoWeek('2026-01-01'), '2026-W01');
  assert.throws(() => isoWeek('2026-02-30'), { code: 'BAD_DATE' });
});

test('datesInWeek lists Mon..Sun', () => {
  const w49 = datesInWeek('2026-W49');
  assert.equal(w49.length, 7);
  assert.equal(w49[0], '2026-11-30');
  assert.equal(w49[6], '2026-12-06');
  assert.equal(datesInWeek('2026-W53')[4], '2027-01-01');
  assert.throws(() => datesInWeek('2025-W53'), { code: 'BAD_PERIOD' });
  assert.throws(() => datesInWeek('2026-W00'), { code: 'BAD_PERIOD' });
});
