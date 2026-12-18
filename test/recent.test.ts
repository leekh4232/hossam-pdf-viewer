import assert from 'node:assert/strict';
import { test } from 'node:test';
import { whenLabel } from '../src/shared/recent.ts';

test('whenLabel says today, yesterday, or the date with the year when it differs', () => {
  const now = new Date(2026, 11, 18, 9, 0).getTime();
  assert.equal(whenLabel(new Date(2026, 11, 18, 0, 5).getTime(), now), '오늘');
  assert.equal(whenLabel(new Date(2026, 11, 17, 23, 59).getTime(), now), '어제');
  assert.equal(whenLabel(new Date(2026, 11, 15, 12).getTime(), now), '12월 15일');
  assert.equal(whenLabel(new Date(2025, 11, 15, 12).getTime(), now), '2025년 12월 15일');
  assert.equal(whenLabel(new Date(2025, 11, 31, 22).getTime(), new Date(2026, 0, 1, 8).getTime()), '어제');
});
