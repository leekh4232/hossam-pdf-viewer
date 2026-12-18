import assert from 'node:assert/strict';
import { test } from 'node:test';
import { oneLine, targetOf } from '../src/viewer/translate.ts';

test('Korean goes into English, and any other language into Korean', () => {
  assert.deepEqual(['ko', 'ko-KR', 'en', 'ja', 'zh-Hant'].map(targetOf), ['en', 'en', 'ko', 'ko', 'ko']);
});

test('the lines of a selection are joined into one, as a page breaks them at its edge', () => {
  assert.equal(oneLine('  A single planter\nfeeds a family.\n\n  Water it '), 'A single planter feeds a family. Water it');
});
