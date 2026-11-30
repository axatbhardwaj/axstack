// FLV-2 (10): exported artifact path normalization and segment-boundary overlap.
import { expect, test } from 'bun:test';
import * as scope from '../../skills/axstack/scripts/fleet-scope.js';

test.each([
  ['/run/evidence', '/run/evidence'],
  ['/run/evidence/', '/run/evidence'],
  ['/run/evidence/a10', '/run/evidence/a10'],
])('normalizePath keeps absolute path %s', (value, expected) => {
  expect(scope.normalizePath(value)).toBe(expected);
});

test.each([
  ['relative', 'run/evidence'],
  ['dot-dot', '/run/evidence/../a1'],
  ['dot', '/run/./evidence'],
  ['empty segment', '/run//evidence'],
  ['root', '/'],
  ['whitespace', '/run/evi dence'],
  ['control character', '/run/\u0000evidence'],
  ['empty', ''],
  ['non-string', 42],
])('normalizePath rejects a %s path', (_, value) => {
  expect(scope.normalizePath(value)).toBeNull();
});

test.each([
  ['/run/a1', '/run/a10', false],
  ['/run/a10', '/run/a1', false],
  ['/run/a1', '/run/a1', true],
  ['/run/a1', '/run/a1/b', true],
  ['/run/a1/b', '/run/a1', true],
  ['/run/failover-a', '/run/failover-b', false],
])('overlaps(%s, %s) is %s on segment boundaries', (a, b, expected) => {
  expect(scope.overlaps(a, b)).toBe(expected);
});
