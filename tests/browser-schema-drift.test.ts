import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createApp } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import {
  memberSchema,
  projectSchema,
  publicJobSchema,
  publicUserSchema,
  threadSchema,
} from '../src/shared/models.js';
import {
  jobEnvelopeSchema,
  threadDetailSchema,
  threadEnvelopeSchema,
  threadPageSchema,
  userEnvelopeSchema,
} from '../src/browser/lib/schemas.js';
import { memberListSchema, projectListSchema } from '../src/browser/dashboard/models.js';
import type { Parser } from '../src/browser/lib/validate.js';

const service = 'http://localhost:4310';
const website = 'https://example.invalid';

// The browser parsers replace these Zod schemas, which match the server's response models.
const zodSchemas = {
  user: z.object({ user: publicUserSchema }),
  projects: z.array(
    projectSchema.extend({ role: z.string(), openThreadCount: z.number().int().min(0).optional() }),
  ),
  members: z.array(memberSchema.extend({ user: publicUserSchema })),
  page: z.object({
    threads: z.array(threadSchema),
    jobs: z.array(publicJobSchema).default([]),
    nextBefore: z.number().nullable(),
  }),
  detail: z.object({ thread: threadSchema, jobs: z.array(publicJobSchema) }),
  thread: z.object({ thread: threadSchema }),
  job: z.object({ job: publicJobSchema, thread: threadSchema.optional() }),
};

function assertSameParse(
  label: string,
  browser: Parser<unknown>,
  shared: z.ZodType,
  payload: unknown,
): void {
  const expected = shared.safeParse(payload);
  assert.equal(
    browser.safeParse(payload).success,
    expected.success,
    `${label}: acceptance differs`,
  );
  if (expected.success) assert.deepStrictEqual(browser.parse(payload), expected.data, label);
}

async function apiPayloads() {
  const store = new Store(':memory:');
  const app = createApp({ store, url: service, demoUrl: website });
  const call = async (
    path: string,
    options: { method?: string; body?: unknown; cookie?: string; bearer?: string } = {},
  ): Promise<unknown> => {
    const response = await app.request(`${service}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        'x-feedback-client-ip': '127.0.0.1',
        'Content-Type': 'application/json',
        ...(options.cookie ? { Cookie: options.cookie } : {}),
        ...(options.bearer ? { Authorization: `Bearer ${options.bearer}` } : {}),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    assert.ok(response.ok, `${path}: ${response.status}`);
    return response.json();
  };
  const signUp = async (name: string) => {
    const email = `${name.toLowerCase()}-${crypto.randomUUID()}@example.invalid`;
    const response = await app.request(`${service}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { 'x-feedback-client-ip': '127.0.0.1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, password: crypto.randomUUID() }),
    });
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);
    return { email, cookie };
  };
  const owner = await signUp('Owner');
  const viewer = await signUp('Viewer');
  const project = z.object({ project: projectSchema }).parse(
    await call('/api/projects', {
      method: 'POST',
      cookie: owner.cookie,
      body: { name: 'Drift', origins: [website, 'http://localhost:4311'] },
    }),
  ).project;
  await call(`/api/projects/${project.id}/members`, {
    method: 'POST',
    cookie: owner.cookie,
    body: { email: viewer.email, role: 'viewer' },
  });
  const created = zodSchemas.thread.parse(
    await call(`/api/projects/${project.id}/threads`, {
      method: 'POST',
      cookie: owner.cookie,
      body: {
        body: 'Tighten the heading.',
        context: {
          url: `${website}/pricing?plan=team`,
          viewport: { width: 1280, height: 800 },
          deployment: 'commit-a',
          anchor: {
            selector: 'main h1',
            feedbackId: null,
            tag: 'h1',
            text: 'Pricing',
            label: '',
            rect: { x: 10.5, y: 20, width: 200, height: 40 },
          },
        },
      },
    }),
  ).thread;
  const reacted = await call(`/api/threads/${created.id}/reactions`, {
    method: 'POST',
    cookie: owner.cookie,
    body: { messageId: created.messages[0]?.id, emoji: '🧑🏿‍❤️‍💋‍🧑🏻' },
  });
  const agent = z.object({ token: z.string() }).parse(
    await call(`/api/projects/${project.id}/credentials`, {
      method: 'POST',
      cookie: owner.cookie,
      body: { name: 'Runner' },
    }),
  ).token;
  const requested = await call(`/api/threads/${created.id}/work`, {
    method: 'POST',
    cookie: owner.cookie,
    body: { revision: zodSchemas.thread.parse(reacted).thread.revision, idempotencyKey: 'drift' },
  });
  const claim = z.object({ job: z.object({ id: z.string() }), lease: z.string() }).parse(
    await call(`/api/projects/${project.id}/work/claim`, {
      method: 'POST',
      bearer: agent,
      body: {},
    }),
  );
  await call(`/api/work/${claim.job.id}/delivery`, {
    method: 'PATCH',
    bearer: agent,
    body: {
      lease: claim.lease,
      delivery: {
        stage: 'reviewed',
        summary: 'Heading tightened.',
        remaining: ['Check mobile.'],
        runUrl: 't3-thread://v1/drift',
        pullRequestUrl: 'https://github.com/example/site/pull/1',
        reviewUrl: 'https://github.com/example/site/pull/1#review',
      },
    },
  });
  const completed = await call(`/api/work/${claim.job.id}/complete`, {
    method: 'POST',
    bearer: agent,
    body: { lease: claim.lease, status: 'review', body: 'Ready.' },
  });
  const threads = `/api/projects/${project.id}/threads`;
  const payloads = {
    me: await call('/api/me', { cookie: owner.cookie }),
    projects: z
      .object({ projects: z.unknown() })
      .parse(await call('/api/projects', { cookie: owner.cookie })).projects,
    members: z
      .object({ members: z.unknown() })
      .parse(await call(`/api/projects/${project.id}/members`, { cookie: owner.cookie })).members,
    page: await call(threads, { cookie: owner.cookie }),
    pageWithoutJobs: await call(`${threads}?jobs=0&events=0`, { cookie: owner.cookie }),
    detail: await call(`/api/threads/${created.id}`, { cookie: owner.cookie }),
    reacted,
    requested,
    completed,
  };
  store.close();
  return payloads;
}

void test('browser parsers and shared Zod schemas agree on real API responses', async () => {
  const payloads = await apiPayloads();
  assert.ok(Array.isArray(payloads.projects));
  const listed = z.array(z.record(z.string(), z.unknown())).parse(payloads.projects);
  assert.ok(listed.every((item) => typeof item.openThreadCount === 'number'));
  const withoutCounts = listed.map(({ openThreadCount: _count, ...rest }) => rest);
  assert.equal('jobs' in z.record(z.string(), z.unknown()).parse(payloads.pageWithoutJobs), false);
  const page = zodSchemas.page.parse(payloads.page);
  assert.ok(page.jobs[0]?.delivery?.details.runUrl);
  assert.ok(zodSchemas.detail.parse(payloads.detail).thread.messages[0]?.reactions.length);

  assertSameParse('me', userEnvelopeSchema, zodSchemas.user, payloads.me);
  assertSameParse('projects', projectListSchema, zodSchemas.projects, payloads.projects);
  assertSameParse('projects without counts', projectListSchema, zodSchemas.projects, withoutCounts);
  assertSameParse('members', memberListSchema, zodSchemas.members, payloads.members);
  assertSameParse('page', threadPageSchema, zodSchemas.page, payloads.page);
  assertSameParse('page without jobs', threadPageSchema, zodSchemas.page, payloads.pageWithoutJobs);
  assertSameParse('detail', threadDetailSchema, zodSchemas.detail, payloads.detail);
  assertSameParse('reaction', threadEnvelopeSchema, zodSchemas.thread, payloads.reacted);
  assertSameParse('work request', jobEnvelopeSchema, zodSchemas.job, payloads.requested);
  assertSameParse('work result', jobEnvelopeSchema, zodSchemas.job, payloads.completed);

  // Both reject the same corrupted responses.
  const [thread] = page.threads;
  const [job] = page.jobs;
  assert.ok(thread && job.delivery);
  const delivery = job.delivery;
  const rejects = (
    label: string,
    browser: Parser<unknown>,
    shared: z.ZodType,
    payload: unknown,
  ) => {
    assert.equal(shared.safeParse(payload).success, false, label);
    assertSameParse(label, browser, shared, payload);
  };
  const withContext = (change: object) => ({
    thread: { ...thread, context: { ...thread.context, ...change } },
  });
  const withDelivery = (change: object) => ({
    job: { ...job, delivery: { ...delivery, details: { ...delivery.details, ...change } } },
  });
  const reaction = { emoji: 'ok', actorId: 'a', name: 'A' };
  rejects('emoji', threadEnvelopeSchema, zodSchemas.thread, {
    thread: { ...thread, messages: [{ ...thread.messages[0], reactions: [reaction] }] },
  });
  rejects('context key', threadEnvelopeSchema, zodSchemas.thread, withContext({ extra: true }));
  rejects(
    'context url',
    threadEnvelopeSchema,
    zodSchemas.thread,
    withContext({ url: 'not a url' }),
  );
  rejects('delivery stage', jobEnvelopeSchema, zodSchemas.job, withDelivery({ stage: 'merged' }));
  rejects(
    'evidence',
    jobEnvelopeSchema,
    zodSchemas.job,
    withDelivery({ reviewUrl: 'http://x.invalid' }),
  );
  rejects('origin', projectListSchema, zodSchemas.projects, [
    { ...listed[0], origins: ['http://example.invalid'] },
  ]);
});
