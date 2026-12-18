import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileNameFromUrl, isPdfUrl, originPattern, viewerHref } from '../src/shared/source.ts';

test('isPdfUrl accepts file and web addresses ending in .pdf', () => {
  assert.equal(isPdfUrl('file:///Users/me/Documents/guide.pdf'), true);
  assert.equal(isPdfUrl('https://example.org/files/REPORT.PDF'), true);
  assert.equal(isPdfUrl('https://example.org/guide.pdf?download=1#page=2'), true);
  assert.equal(isPdfUrl('https://example.org/%EC%95%88%EB%82%B4.pdf'), true);
});

test('isPdfUrl rejects other addresses', () => {
  assert.equal(isPdfUrl('https://example.org/guide.html'), false);
  assert.equal(isPdfUrl('https://example.org/view?file=guide.pdf'), false);
  assert.equal(isPdfUrl('chrome://settings/a.pdf'), false);
  assert.equal(isPdfUrl('not an address'), false);
});

test('fileNameFromUrl gives the decoded last part of the path, else the host', () => {
  assert.equal(fileNameFromUrl('file:///Users/me/%EB%8F%84%EC%8B%9C%20%ED%85%83%EB%B0%AD.pdf'), '도시 텃밭.pdf');
  assert.equal(fileNameFromUrl('https://example.org/'), 'example.org');
});

test('originPattern keeps the scheme, host and port', () => {
  assert.equal(originPattern('http://localhost:8080/files/a.pdf'), 'http://localhost:8080/*');
});

test('viewerHref passes the address as an encoded file parameter', () => {
  const href = viewerHref('chrome-extension://abc/viewer.html', 'https://example.org/a b.pdf?x=1&y=2');
  assert.equal(new URL(href).searchParams.get('file'), 'https://example.org/a b.pdf?x=1&y=2');
});
