import test from 'node:test';
import assert from 'node:assert/strict';
import { slug } from '../src/slug.js';

test('joins words with a dash', () => {
  assert.equal(slug('Hello World'), 'hello-world');
});

test('drops a dash at either end', () => {
  assert.equal(slug('  Hello World!  '), 'hello-world');
});

test('collapses repeated separators into one dash', () => {
  assert.equal(slug('Hello,  World -- again'), 'hello-world-again');
});
