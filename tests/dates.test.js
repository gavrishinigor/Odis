import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, diffDays, formatLong, formatRelative, isISO, isValidTime, monthGrid, shiftMonth } from '../js/core/dates.js';

test('даты', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(diffDays('2026-11-18', '2026-11-15'), 3);
  assert.equal(isISO('2026-02-30'), false);
  assert.equal(isISO('2026-11-18'), true);
  assert.equal(formatLong('2026-11-18'), 'среда, 18 ноября');
  assert.equal(formatRelative('2026-11-19', '2026-11-18'), 'Завтра');
  assert.equal(formatRelative('2026-11-17', '2026-11-18'), 'Вчера');
  assert.equal(formatRelative('2026-11-21', '2026-11-18'), 'сб, 21 ноября');
  assert.equal(isValidTime('09:30'), true);
  assert.equal(isValidTime('24:00'), false);
});

test('календарь начинается с понедельника и показывает все дни месяца', () => {
  const december = monthGrid('2026-12-11');
  assert.deepEqual(december.slice(0, 7), [null, '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
  assert.equal(december.filter(Boolean).length, 31);
  assert.equal(december.at(-1), null);
  const february = monthGrid('2024-02-01');
  assert.equal(february.filter(Boolean).at(-1), '2024-02-29');
  assert.equal(monthGrid('2027-02-13').length, 28);
  assert.equal(monthGrid('2026-08-01').length, 42);
  assert.equal(shiftMonth('2026-01-31', 1), '2026-02-28');
  assert.equal(shiftMonth('2026-12-31', 1), '2027-01-31');
  assert.equal(shiftMonth('2026-01-01', -1), '2025-12-01');
});
