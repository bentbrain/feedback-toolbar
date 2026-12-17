import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { getEmojiFavourites, recordEmojiChoice } from '../src/browser/emoji-favourites.js';
import { installStorage } from './browser-storage.js';

const storageKey = (actorId: string) => `feedback-emoji-favourites-v1:${actorId}`;

void test('favourites rank by use, break ties by recency and keep the top eight', async (t) => {
  const storage = installStorage();
  t.after(() => {
    storage.restore();
  });
  for (const emoji of ['👍', '🎉', '👍', '🔥', '👀']) await recordEmojiChoice('actor-rank', emoji);
  assert.deepEqual(getEmojiFavourites('actor-rank'), ['👍', '👀', '🔥', '🎉']);

  for (const emoji of ['😀', '😂', '🙏', '❤️', '✅', '🚀'])
    await recordEmojiChoice('actor-rank', emoji);
  const favourites = getEmojiFavourites('actor-rank');
  assert.equal(favourites.length, 8);
  assert.equal(favourites[0], '👍');
  assert.equal(favourites.includes('🎉'), false);

  // Choices are stored per actor and shared with other frames through localStorage.
  assert.deepEqual(getEmojiFavourites('actor-other'), []);
  const stored = z
    .array(z.object({ emoji: z.string(), count: z.number() }))
    .parse(JSON.parse(storage.local.getItem(storageKey('actor-rank')) ?? '[]'));
  assert.deepEqual(
    stored.find((entry) => entry.emoji === '👍'),
    { emoji: '👍', count: 2 },
  );
});

void test('choices made in another frame are read from shared storage', async (t) => {
  const storage = installStorage();
  t.after(() => {
    storage.restore();
  });
  storage.local.setItem(
    storageKey('actor-shared'),
    JSON.stringify([
      { emoji: '🎉', count: 1 },
      { emoji: '🚀', count: 5 },
    ]),
  );
  assert.deepEqual(getEmojiFavourites('actor-shared'), ['🚀', '🎉']);
  await recordEmojiChoice('actor-shared', '🎉');
  assert.deepEqual(JSON.parse(storage.local.getItem(storageKey('actor-shared')) ?? ''), [
    { emoji: '🎉', count: 2 },
    { emoji: '🚀', count: 5 },
  ]);
});

void test('invalid stored history is ignored rather than shown', (t) => {
  const storage = installStorage();
  t.after(() => {
    storage.restore();
  });
  for (const { actor, value } of [
    { actor: 'actor-text', value: [{ emoji: 'not an emoji', count: 3 }] },
    { actor: 'actor-count', value: [{ emoji: '👍', count: -1 }] },
    { actor: 'actor-shape', value: { emoji: '👍', count: 1 } },
  ]) {
    storage.local.setItem(storageKey(actor), JSON.stringify(value));
    assert.deepEqual(getEmojiFavourites(actor), []);
  }
});

void test('choices are remembered for the session when storage is full or blocked', async (t) => {
  const storage = installStorage();
  t.after(() => {
    storage.restore();
  });
  storage.local.failWrites(true);
  await recordEmojiChoice('actor-full', '👀');
  await recordEmojiChoice('actor-full', '🔥');
  await recordEmojiChoice('actor-full', '👀');
  assert.deepEqual(getEmojiFavourites('actor-full'), ['👀', '🔥']);
  assert.equal(storage.local.getItem(storageKey('actor-full')), null);
});
