import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import data from 'emojibase-data/en/data.json' with { type: 'json' };
import messages from 'emojibase-data/en/messages.json' with { type: 'json' };
import { z } from 'zod';
import { emojiSchema } from '../src/shared/models.js';
import { emojiDataResponse } from '../src/server/emoji-data.js';

void test('single Unicode emoji validation covers flags, skin tones and joined sequences', () => {
  for (const emoji of [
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
    assert.equal(emojiSchema.parse(emoji), emoji);
  }
  for (const input of [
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
    assert.equal(emojiSchema.safeParse(input).success, false, JSON.stringify(input));
  }
});

void test('every selectable Emojibase 17 emoji and skin variant passes the API schema', async () => {
  const entry = z.object({ emoji: emojiSchema });
  const entries = z
    .array(entry.extend({ skins: z.array(entry).optional() }))
    .parse(await emojiDataResponse('data.json').json());
  assert.equal(entries.length, data.filter((emoji) => emoji.group !== undefined).length);
  assert.ok(entries.flatMap((emoji) => [emoji, ...(emoji.skins ?? [])]).length > 3900);
  // Canonicalization also keeps the existing quick reaction and picker equivalent.
  assert.ok(entries.some((emoji) => emoji.emoji === '👍'));
  assert.ok(entries.some((emoji) => emoji.emoji === '🇦🇺'));
  assert.ok(entries.some((emoji) => emoji.emoji === '👨‍👩‍👧‍👦'));
});

void test('self-hosted data includes the exact dataset license and rejects unknown files', async () => {
  const license = await readFile(new URL(import.meta.resolve('emojibase-data/LICENSE')), 'utf8');
  assert.equal(await emojiDataResponse('license.txt').text(), license);
  assert.equal(emojiDataResponse('../data.json').status, 404);
});

void test('pruned emoji data and messages stay within byte budgets while preserving picker fields', async () => {
  const rawDataBytes = Buffer.byteLength(JSON.stringify(data));
  const rawMessagesBytes = Buffer.byteLength(JSON.stringify(messages));
  const dataText = await emojiDataResponse('data.json').text();
  const messagesText = await emojiDataResponse('messages.json').text();
  const prunedDataBytes = Buffer.byteLength(dataText);
  const prunedMessagesBytes = Buffer.byteLength(messagesText);
  assert.ok(
    prunedDataBytes < rawDataBytes * 0.5 && prunedDataBytes < 350_000,
    `Expected pruned data.json (${prunedDataBytes} B) to be under 50% of raw (${rawDataBytes} B) and 350 KB`,
  );
  assert.ok(
    prunedMessagesBytes < rawMessagesBytes * 0.25 && prunedMessagesBytes < 1_200,
    `Expected pruned messages.json (${prunedMessagesBytes} B) to be under 25% of raw (${rawMessagesBytes} B) and 1.2 KB`,
  );

  const skinSchema = z
    .object({
      emoji: emojiSchema,
      tone: z.union([z.number(), z.array(z.number())]),
    })
    .strict();
  const entrySchema = z
    .object({
      emoji: emojiSchema,
      group: z.number(),
      version: z.number(),
      label: z.string(),
      tags: z.array(z.string()).min(1).optional(),
      subgroup: z.number().optional(),
      skins: z.array(skinSchema).min(1).optional(),
    })
    .strict();
  const entries = z.array(entrySchema).parse(JSON.parse(dataText));
  assert.equal(entries.length, data.filter((emoji) => emoji.group !== undefined).length);

  const parsedMessages = z
    .object({
      groups: z.array(z.object({ key: z.string(), message: z.string(), order: z.number() })),
      skinTones: z.array(z.object({ key: z.string(), message: z.string() })),
      subgroups: z.array(z.object({ key: z.string(), message: z.string(), order: z.number() })),
    })
    .strict()
    .parse(JSON.parse(messagesText));
  assert.equal(
    parsedMessages.groups.some((group) => group.key === 'component'),
    false,
  );
  assert.equal(
    parsedMessages.groups.length,
    messages.groups.filter((group) => group.key !== 'component').length,
  );
  assert.deepEqual(parsedMessages.skinTones, messages.skinTones);
  assert.deepEqual(
    parsedMessages.subgroups.map((subgroup) => subgroup.key),
    ['country-flag', 'subdivision-flag'],
  );

  const flagOrders = new Set(parsedMessages.subgroups.map((subgroup) => subgroup.order));
  const australia = entries.find((entry) => entry.emoji === '🇦🇺');
  assert.ok(australia?.subgroup !== undefined && flagOrders.has(australia.subgroup));
  const smile = entries.find((entry) => entry.emoji === '😀');
  assert.equal(smile?.subgroup, undefined);
  const thumbsUp = entries.find((entry) => entry.emoji === '👍');
  assert.ok(thumbsUp?.skins);
  assert.equal(thumbsUp.skins.length, 5);
  assert.ok(thumbsUp.skins.every((skin) => typeof skin.tone === 'number'));
  const handshake = entries.find((entry) => entry.emoji === '🤝');
  assert.ok(handshake?.skins?.some((skin) => Array.isArray(skin.tone)));
});

void test('emoji data supports If-None-Match 304 revalidation and empty HEAD responses', async () => {
  for (const file of ['data.json', 'messages.json', 'license.txt']) {
    const url = `http://localhost/api/emoji-data/v1/en/${file}`;
    const full = emojiDataResponse(file);
    assert.equal(full.status, 200);
    const etag = full.headers.get('etag');
    assert.ok(etag);
    assert.match(etag, /^"[a-f0-9]+"$/);
    const body = await full.text();
    assert.ok(body.length > 0);

    for (const ifNoneMatch of [etag, `W/${etag}`, `"stale", W/${etag}, "other"`, '*']) {
      const notModified = emojiDataResponse(
        file,
        new Request(url, { headers: { 'If-None-Match': ifNoneMatch } }),
      );
      assert.equal(notModified.status, 304, `Expected 304 for ${file} with ${ifNoneMatch}`);
      assert.equal(await notModified.text(), '');
      assert.equal(notModified.headers.get('etag'), etag);
      assert.equal(
        notModified.headers.get('cache-control'),
        'public, max-age=3600, stale-while-revalidate=86400',
      );
      assert.equal(
        notModified.headers.get('link'),
        '</api/emoji-data/v1/en/license.txt>; rel="license"',
      );
      assert.equal(notModified.headers.get('x-content-type-options'), 'nosniff');
      assert.match(notModified.headers.get('content-security-policy') ?? '', /connect-src 'self'/);
    }

    const mismatched = emojiDataResponse(
      file,
      new Request(url, { headers: { 'If-None-Match': '"000000"' } }),
    );
    assert.equal(mismatched.status, 200);
    assert.equal(await mismatched.text(), body);

    const head = emojiDataResponse(file, new Request(url, { method: 'HEAD' }));
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('etag'), etag);
    assert.equal(await head.text(), '');
  }
});
