import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  boundedMessage,
  feedbackAnchors,
  feedbackPins,
  maxPins,
} from '../src/browser/pin-protocol.js';

const url = 'https://example.com/pricing';
const pins = (items: unknown[]) => ({ type: 'feedback:pins', url, items });

void test('feedback pin messages accept the exact protocol shape', () => {
  const message = pins([
    { threadId: 'thread-1', selector: '#hero > svg' },
    { threadId: 'thread_2', selector: 'main [data-feedback-id="cta"]' },
  ]);
  assert.equal(feedbackPins(message), true);
  assert.equal(feedbackPins(pins([])), true);
  assert.equal(feedbackPins(pins(Array.from({ length: maxPins }, (_, i) => pinAt(i)))), true);
});

void test('feedback pin messages reject extra fields, malformed pins and duplicate threads', () => {
  const pin = { threadId: 'thread-1', selector: '#hero' };
  for (const message of [
    { ...pins([pin]), extra: true },
    { type: 'feedback:anchors', url, items: [pin] },
    { type: 'feedback:pins', url: 7, items: [pin] },
    { type: 'feedback:pins', url: `https://example.com/${'a'.repeat(1500)}`, items: [pin] },
    pins([{ ...pin, extra: 1 }]),
    pins([{ threadId: 'thread-1' }]),
    pins([{ threadId: 'thread 1', selector: '#hero' }]),
    pins([{ threadId: '', selector: '#hero' }]),
    pins([{ threadId: 'a'.repeat(121), selector: '#hero' }]),
    pins([{ threadId: 'thread-1', selector: '' }]),
    pins([{ threadId: 'thread-1', selector: 'a'.repeat(701) }]),
    // One thread can only own one pin, otherwise the host could open the wrong thread.
    pins([pin, { threadId: 'thread-1', selector: '#footer' }]),
    pins(Array.from({ length: maxPins + 1 }, (_, i) => pinAt(i))),
    pins([null]),
    [pin],
    null,
  ])
    assert.equal(feedbackPins(message), false, JSON.stringify(message).slice(0, 120));
});

void test('feedback anchor messages reuse the pin rules under their own type', () => {
  const items = [{ threadId: 'thread-1', selector: '#hero' }];
  assert.equal(feedbackAnchors({ type: 'feedback:anchors', url, items }), true);
  assert.equal(feedbackAnchors({ type: 'feedback:pins', url, items }), false);
  assert.equal(feedbackAnchors({ type: 'feedback:anchors', url, items, extra: 1 }), false);
  assert.equal(
    feedbackAnchors({ type: 'feedback:anchors', url, items: [...items, ...items] }),
    false,
  );
});

void test('bounded messages limit depth, size, keys and non-JSON values before parsing', () => {
  assert.equal(boundedMessage(pins([{ threadId: 't', selector: '#a' }])), true);
  assert.equal(boundedMessage({ type: 'feedback:close', ok: true, count: 1, value: null }), true);

  // Top-level messages must be plain objects.
  for (const value of ['feedback:pins', 1, null, [], undefined])
    assert.equal(boundedMessage(value), false);

  let nested: unknown = 'leaf';
  for (let depth = 0; depth < 8; depth++) nested = { nested };
  assert.equal(boundedMessage(nested), true);
  assert.equal(boundedMessage({ nested }), false);

  assert.equal(boundedMessage({ value: 'a'.repeat(9000) }), true);
  assert.equal(boundedMessage({ value: 'a'.repeat(9001) }), false);
  // The total string budget applies across fields, not only per string.
  const strings = Object.fromEntries(
    Array.from({ length: 27 }, (_, i) => [`k${i}`, 'a'.repeat(9000)]),
  );
  assert.equal(boundedMessage(strings), false);

  const keys = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, i]));
  assert.equal(boundedMessage(keys(40)), true);
  assert.equal(boundedMessage(keys(41)), false);
  assert.equal(boundedMessage({ ['k'.repeat(81)]: 1 }), false);

  assert.equal(boundedMessage({ items: Array.from({ length: maxPins }, () => 1) }), true);
  assert.equal(boundedMessage({ items: Array.from({ length: maxPins + 1 }, () => 1) }), false);
  // A total node budget bounds work even when each array is within its own limit.
  assert.equal(
    boundedMessage({
      groups: Array.from({ length: 20 }, () => Array.from({ length: maxPins }, () => 1)),
    }),
    false,
  );

  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, () => 1, Symbol('x'), 1n])
    assert.equal(boundedMessage({ value }), false);
});

function pinAt(index: number) {
  return { threadId: `thread-${index}`, selector: `#item-${index}` };
}
