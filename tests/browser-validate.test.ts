import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emojiDataResponse } from '../src/server/emoji-data.js';
import { defaultTheme as sharedDefaultTheme } from '../src/shared/models.js';
import {
  contextSchema,
  defaultTheme,
  projectSchema,
  publicJobSchema,
  themeOverridesSchema,
  themeSchema,
  threadSchema,
} from '../src/browser/lib/schemas.js';
import { array, emoji, origin, record } from '../src/browser/lib/validate.js';

void test('browser defaultTheme matches shared defaultTheme and themeSchema enforces strictness', () => {
  assert.deepEqual(defaultTheme, sharedDefaultTheme);
  assert.deepEqual(themeSchema.parse({}), sharedDefaultTheme);
  assert.equal(themeSchema.safeParse({ accent: 'blue' }).success, false);
  assert.equal(themeSchema.safeParse({ mode: 'light', extra: true }).success, false);
  assert.deepEqual(themeOverridesSchema.parse({ mode: 'dark' }), { mode: 'dark' });
  assert.equal(themeOverridesSchema.safeParse({ unknown: 1 }).success, false);
});

void test('browser origin validation matches shared origin rules', () => {
  assert.equal(origin('https://example.com'), 'https://example.com');
  assert.equal(origin('http://localhost:4310'), 'http://localhost:4310');
  assert.equal(origin('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  for (const invalid of [
    'http://example.com',
    'https://example.com/path',
    'https://user:pass@example.com',
    'javascript:alert(1)',
    'not a url',
  ]) {
    assert.throws(() => origin(invalid), invalid);
  }
});

void test('browser emoji validation accepts every Emojibase 17 entry and rejects invalid strings', async () => {
  const entries = array(await emojiDataResponse('data.json').json(), (item) => {
    const entry = record(item);
    return {
      emoji: emoji(entry.emoji),
      skins:
        entry.skins === undefined ? [] : array(entry.skins, (skin) => emoji(record(skin).emoji)),
    };
  });
  const count = entries.reduce((sum, entry) => sum + 1 + entry.skins.length, 0);
  assert.ok(count > 3900);
  for (const valid of [
    '👍',
    '❤️',
    '❤',
    '🦋',
    '👍🏽',
    '🇦🇺',
    '🏳️‍🌈',
    '👨‍👩‍👧‍👦',
    '👩🏽‍💻',
    '🧑🏿‍❤️‍💋‍🧑🏻',
    '🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}',
    '1️⃣',
  ]) {
    assert.equal(emoji(valid), valid);
  }
  for (const invalid of [
    '',
    'hello',
    'https://example.com/😀',
    '😀😀',
    '👍 🦋',
    '😀\n',
    ' 😀',
    '😀 word',
    '1',
    '🇦',
    '😀\u200d',
    'a'.repeat(65),
  ]) {
    assert.throws(() => emoji(invalid), JSON.stringify(invalid));
  }
});

void test('browser schemas parse valid projects, contexts, threads and jobs', () => {
  const project = projectSchema.parse({
    id: 'p1',
    name: 'Site',
    origins: ['https://example.com'],
    theme: defaultTheme,
    createdAt: '2026-01-01T00:00:00.000Z',
    createdBy: 'u1',
  });
  assert.equal(project.id, 'p1');

  const context = contextSchema.parse({
    url: 'https://example.com/page',
    viewport: { width: 1280, height: 800 },
    deployment: null,
    anchor: {
      selector: 'h1',
      feedbackId: null,
      tag: 'h1',
      text: 'Hello',
      label: '',
      rect: { x: 0, y: 0, width: 100, height: 20 },
    },
  });
  assert.equal(context.anchor.tag, 'h1');
  assert.equal(contextSchema.safeParse({ ...context, extra: true }).success, false);

  const thread = threadSchema.parse({
    id: 't1',
    projectId: 'p1',
    context,
    status: 'open',
    messages: [
      {
        id: 'm1',
        actorId: 'u1',
        author: 'Alex',
        kind: 'human',
        body: 'Hi',
        createdAt: '2026-01-01T00:00:00.000Z',
        reactions: [{ emoji: '👍', actorId: 'u1', name: 'Alex' }],
      },
    ],
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(thread.messages[0]?.reactions[0]?.emoji, '👍');

  const job = publicJobSchema.parse({
    id: 'j1',
    projectId: 'p1',
    threadId: 't1',
    requestedBy: 'u1',
    revision: 1,
    status: 'review',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    claimedBy: 'agent',
    leaseExpiresAt: null,
    runId: null,
    result: 'Done',
    delivery: {
      reportedAt: '2026-01-01T00:05:00.000Z',
      details: {
        stage: 'verified',
        summary: 'Shipped',
        remaining: [],
        runUrl: 't3-thread://v1/abc',
        pullRequestUrl: 'https://github.com/org/repo/pull/1',
        reviewUrl: 'https://github.com/org/repo/pull/1#pullrequestreview-1',
        deploymentUrl: 'https://example.com',
        verificationUrl: 'https://example.com/check',
        commit: 'a'.repeat(40),
      },
    },
  });
  assert.equal(job.delivery?.details.stage, 'verified');
});
