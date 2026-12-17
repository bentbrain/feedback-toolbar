import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PublicJob, Thread } from '../src/shared/models.js';
import { newestJob, newestThread, requestWork } from '../src/browser/mutations.js';
import { ApiError } from '../src/browser/ui.js';

function thread(revision: number, overrides: Partial<Thread> = {}): Thread {
  return {
    id: 'thread-1',
    projectId: 'project-1',
    context: {
      url: 'https://example.com/',
      viewport: { width: 1280, height: 720 },
      deployment: null,
      anchor: {
        selector: '#hero',
        feedbackId: null,
        tag: 'section',
        text: '',
        label: '',
        rect: { x: 0, y: 0, width: 10, height: 10 },
      },
    },
    status: 'open',
    messages: [],
    revision,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function job(overrides: Partial<PublicJob> = {}): PublicJob {
  return {
    id: 'job-1',
    projectId: 'project-1',
    threadId: 'thread-1',
    requestedBy: 'user-1',
    revision: 1,
    status: 'queued',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    claimedBy: null,
    leaseExpiresAt: null,
    runId: null,
    result: null,
    ...overrides,
  };
}

interface Call {
  path: string;
  body: unknown;
}
function api(results: (() => unknown)[]) {
  const calls: Call[] = [];
  return {
    calls,
    request: (path: string, options: { method: string; body: unknown }) => {
      calls.push({ path, body: options.body });
      const next = results.shift();
      if (!next) throw new Error('Unexpected request.');
      return Promise.resolve().then(next);
    },
  };
}

const keyOf = (call: Call | undefined) => {
  const body = call?.body;
  return typeof body === 'object' && body !== null && 'idempotencyKey' in body
    ? body.idempotencyKey
    : undefined;
};

void test('work requests reuse their idempotency key after a lost or retryable response', async () => {
  for (const failure of [
    () => {
      throw new TypeError('Failed to fetch');
    },
    () => {
      throw new ApiError('Request failed (503).', 503);
    },
    () => {
      throw new ApiError('Request timed out.', 408);
    },
    // A response that cannot be parsed may still mean the server queued the job.
    () => ({ unexpected: true }),
  ]) {
    const keys = new Map<string, string>();
    const server = api([failure, () => ({ job: job({ revision: 3 }) })]);
    await assert.rejects(requestWork(thread(3), keys, server.request));
    assert.equal(keys.size, 1);
    await requestWork(thread(3), keys, server.request);
    assert.equal(server.calls[0]?.path, '/api/threads/thread-1/work');
    assert.deepEqual(server.calls[0].body, {
      revision: 3,
      idempotencyKey: keyOf(server.calls[0]),
    });
    assert.equal(typeof keyOf(server.calls[0]), 'string');
    assert.equal(keyOf(server.calls[1]), keyOf(server.calls[0]));
    // Success releases the key so a later request is a new piece of work.
    assert.equal(keys.size, 0);
  }
});

void test('work requests drop the key after a definitive rejection or a new revision', async () => {
  const keys = new Map<string, string>();
  const server = api([
    () => {
      throw new ApiError('Thread changed.', 409);
    },
    () => ({ job: job() }),
    () => ({ job: job({ id: 'job-2' }) }),
  ]);
  await assert.rejects(requestWork(thread(3), keys, server.request), { status: 409 });
  assert.equal(keys.size, 0);
  await requestWork(thread(3), keys, server.request);
  assert.notEqual(keyOf(server.calls[1]), keyOf(server.calls[0]));

  // Separate revisions of one thread are separate requests, even if one is still pending.
  keys.set('thread-1:4', 'pending-key');
  await requestWork(thread(5), keys, server.request);
  assert.notEqual(keyOf(server.calls[2]), 'pending-key');
  assert.equal(keys.get('thread-1:4'), 'pending-key');
});

void test('newestThread keeps the highest known revision of the same thread', () => {
  const incoming = thread(2, { status: 'open' });
  const newer = thread(4, { status: 'resolved' });
  assert.equal(newestThread(incoming, [thread(1), null, newer, thread(3)]), newer);
  assert.equal(newestThread(incoming, [thread(2, { status: 'resolved' })]), incoming);
  assert.equal(newestThread(incoming, [thread(9, { id: 'other' })]), incoming);
  assert.equal(newestThread(incoming, []), incoming);
});

void test('newestJob never regresses a job to an older update or an earlier lifecycle stage', () => {
  const queued = job({ status: 'queued', updatedAt: '2026-01-01T00:00:01.000Z' });
  const running = job({ status: 'running', updatedAt: '2026-01-01T00:00:01.000Z' });
  const review = job({ status: 'review', updatedAt: '2026-01-01T00:00:01.000Z' });
  const later = job({ status: 'queued', updatedAt: '2026-01-01T00:00:02.000Z' });

  // A stale poll response cannot overwrite a later update.
  assert.equal(newestJob(queued, [later]), later);
  assert.equal(newestJob(later, [running]), later);
  // With identical timestamps, a later lifecycle stage wins in either order.
  assert.equal(newestJob(queued, [running]), running);
  assert.equal(newestJob(running, [queued]), running);
  assert.equal(newestJob(running, [review]), review);
  const terminal: PublicJob['status'][] = ['failed', 'cancelled'];
  for (const status of terminal) {
    const finished = job({ status, updatedAt: '2026-01-01T00:00:01.000Z' });
    assert.equal(newestJob(running, [finished]), finished);
  }
  // Other jobs never replace the incoming job.
  assert.equal(newestJob(queued, [job({ id: 'job-2', status: 'review' })]), queued);
});
