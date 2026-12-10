import { test } from 'node:test';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { readFile } from 'node:fs/promises';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { z } from 'zod';
import { createApp } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import { withCompression } from '../src/server/compression.js';
import { compactDemoHtml, demoResponse } from '../src/server/http-cache.js';
import { token } from '../src/server/security.js';
import { verifiedProxyIp } from '../src/server/proxy-signature.js';
import { projectSchema, threadSchema } from '../src/shared/models.js';

const origin = 'http://localhost:4310';
const website = 'https://example.invalid';
const releaseVersion = 'a'.repeat(40);
const dashboardHtml = `<!doctype html><html><head><meta name="csp-nonce" content="__FEEDBACK_NONCE__"><script src="/assets/${releaseVersion}/dashboard-assets/entry-abc.js"></script></head><body><script nonce="__FEEDBACK_NONCE__">window.__ok=1;</script></body></html>`;

const assetPayload = new Map<string, Uint8Array>([
  ['dist/toolbar.js', Buffer.from(`console.log("toolbar");${'// pad\n'.repeat(80)}`)],
  ['dist/embed.js', Buffer.from(`console.log("embed");${'// pad\n'.repeat(80)}`)],
  ['dist/embed-module.js', Buffer.from(`export const x=1;${'// pad\n'.repeat(80)}`)],
  ['dist/styles.css', Buffer.from(`body{color:#000}${'.a{margin:0}\n'.repeat(80)}`)],
  [
    'assets/icon.svg',
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg">${'<rect width="1" height="1"/>'.repeat(30)}</svg>`,
    ),
  ],
  [
    'dist/dashboard/client/dashboard-assets/entry-abc.js',
    Buffer.from(`export function boot(){return "dashboard";}${'// pad\n'.repeat(80)}`),
  ],
  [
    'dist/dashboard/client/dashboard-assets/toolbar-ui.js',
    Buffer.from(`export function mountToolbar(){}${'// pad\n'.repeat(80)}`),
  ],
  ['dist/dashboard/client/dashboard-assets/font-abc.woff2', Buffer.from('wOF2' + 'x'.repeat(1024))],
]);

function fixture() {
  const store = new Store(':memory:');
  const app = createApp({
    store,
    url: origin,
    demoUrl: 'http://localhost:4311',
    dashboard: dashboardHtml,
    asset: (file) => {
      const value = assetPayload.get(file);
      if (value) return Promise.resolve(value);
      const error = Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return Promise.reject(error);
    },
  });
  const call = (
    path: string,
    options: {
      method?: string;
      cookie?: string;
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const headers = new Headers(options.headers);
    if (options.cookie) headers.set('cookie', options.cookie);
    if (options.body !== undefined) headers.set('content-type', 'application/json');
    return app.fetch(
      new Request(`${origin}${path}`, {
        method: options.method ?? 'GET',
        headers,
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      }),
    );
  };
  async function signup(name = 'Owner') {
    const email = `${name.toLowerCase()}-${Math.random().toString(36).slice(2)}@example.invalid`;
    const response = await call('/api/auth/sign-up/email', {
      method: 'POST',
      body: { name, email, password: 'correct-horse-battery-staple' },
    });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);
    return { email, cookie };
  }
  async function createProject(cookie: string, name = 'Wire test') {
    const response = await call('/api/projects', {
      method: 'POST',
      cookie,
      body: { name, origins: [website] },
    });
    assert.equal(response.status, 201);
    return z.object({ project: projectSchema }).parse(await response.json()).project;
  }
  async function createThread(cookie: string, projectId: string, body = 'First comment') {
    const response = await call(`/api/projects/${projectId}/threads`, {
      method: 'POST',
      cookie,
      body: {
        body,
        context: {
          url: `${website}/`,
          viewport: { width: 1280, height: 800 },
          deployment: null,
          anchor: {
            selector: 'main h1',
            feedbackId: 'hero-heading',
            tag: 'h1',
            text: 'Heading',
            label: 'Heading',
            rect: { x: 10, y: 20, width: 200, height: 40 },
          },
        },
      },
    });
    assert.equal(response.status, 201);
    return z.object({ thread: threadSchema }).parse(await response.json()).thread;
  }
  return { app, store, call, signup, createProject, createThread };
}

function rawRequest(
  method: 'GET' | 'HEAD',
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; headers: import('node:http').IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks),
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function rawGet(
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; headers: import('node:http').IncomingHttpHeaders; body: Buffer }> {
  return rawRequest('GET', url, headers);
}

void test('Node compression layer negotiates br/gzip, sets Vary, skips tiny/woff2, and supports weak ETag 304', async (t) => {
  const f = fixture();
  const server = serve({
    fetch: withCompression((request) => {
      const url = new URL(request.url);
      return f.app.fetch(new Request(`${origin}${url.pathname}${url.search}`, request));
    }),
    port: 0,
    hostname: '127.0.0.1',
  });
  await once(server, 'listening');
  t.after(() => {
    server.close();
    f.store.close();
  });
  const port = z.object({ port: z.number() }).parse(server.address()).port;
  const base = `http://127.0.0.1:${port}`;

  // Cold-cache HEAD -> conditional 304 -> GET parity on emoji data with gzip.
  const coldHead = await rawRequest('HEAD', `${base}/api/emoji-data/v1/en/messages.json`, {
    'Accept-Encoding': 'gzip',
  });
  assert.equal(coldHead.status, 200);
  const coldEtag = coldHead.headers.etag ?? '';
  assert.match(coldEtag, /^W\/"[a-f0-9]+"$/);
  assert.match(coldHead.headers.vary ?? '', /Accept-Encoding/i);

  const cold304 = await rawGet(`${base}/api/emoji-data/v1/en/messages.json`, {
    'Accept-Encoding': 'gzip',
    'If-None-Match': coldEtag,
  });
  assert.equal(cold304.status, 304);
  assert.equal(cold304.headers.etag, coldEtag);
  assert.match(cold304.headers.vary ?? '', /Accept-Encoding/i);

  const coldGet = await rawGet(`${base}/api/emoji-data/v1/en/messages.json`, {
    'Accept-Encoding': 'gzip',
  });
  assert.equal(coldGet.status, 200);
  assert.equal(coldGet.headers['content-encoding'], 'gzip');
  assert.equal(coldGet.headers.etag, coldEtag);
  assert.match(coldGet.headers.vary ?? '', /Accept-Encoding/i);

  // Brotli preferred over gzip when client accepts both.
  const br = await rawGet(`${base}/toolbar.js`, { 'Accept-Encoding': 'gzip, deflate, br' });
  assert.equal(br.status, 200);
  assert.equal(br.headers['content-encoding'], 'br');
  assert.match(br.headers.vary ?? '', /Accept-Encoding/i);
  assert.equal(Number(br.headers['content-length']), br.body.byteLength);
  assert.ok(br.body.byteLength < (assetPayload.get('dist/toolbar.js')?.byteLength ?? 0));
  assert.deepEqual(brotliDecompressSync(br.body), assetPayload.get('dist/toolbar.js'));
  const weakEtag = br.headers.etag ?? '';
  assert.match(weakEtag, /^W\/"[a-f0-9]{16}"$/);

  // Subsequent conditional request with the weak ETag hits 304 with matching validator and Vary.
  const revalidated = await rawGet(`${base}/toolbar.js`, {
    'Accept-Encoding': 'br',
    'If-None-Match': weakEtag,
  });
  assert.equal(revalidated.status, 304);
  assert.equal(revalidated.headers.etag, weakEtag);
  assert.match(revalidated.headers.vary ?? '', /Accept-Encoding/i);
  assert.equal(revalidated.body.byteLength, 0);

  // Gzip when client only accepts gzip.
  const gz = await rawGet(`${base}/toolbar.js`, { 'Accept-Encoding': 'gzip' });
  assert.equal(gz.status, 200);
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.deepEqual(gunzipSync(gz.body), assetPayload.get('dist/toolbar.js'));

  // Identity skips compression while still sending Vary: Accept-Encoding.
  const id = await rawGet(`${base}/toolbar.js`, { 'Accept-Encoding': 'identity' });
  assert.equal(id.status, 200);
  assert.equal(id.headers['content-encoding'], undefined);
  assert.match(id.headers.vary ?? '', /Accept-Encoding/i);
  assert.deepEqual(id.body, assetPayload.get('dist/toolbar.js'));

  // Tiny responses (< 256 bytes) skip compression.
  const tiny = await rawGet(`${base}/health`, { 'Accept-Encoding': 'br, gzip' });
  assert.equal(tiny.status, 200);
  assert.equal(tiny.headers['content-encoding'], undefined);
  assert.match(tiny.headers.vary ?? '', /Accept-Encoding/i);

  // Already-compressed woff2 fonts are skipped and do not get Content-Encoding.
  const font = await rawGet(`${base}/dashboard-assets/font-abc.woff2`, {
    'Accept-Encoding': 'br, gzip',
  });
  assert.equal(font.status, 200);
  assert.equal(font.headers['content-encoding'], undefined);
  assert.deepEqual(
    font.body,
    assetPayload.get('dist/dashboard/client/dashboard-assets/font-abc.woff2'),
  );
});

void test('static assets emit Cache-Control, ETag, 304 on If-None-Match, and toolbar iframe omits icon link', async (t) => {
  const f = fixture();
  t.after(() => {
    f.store.close();
  });
  const owner = await f.signup();
  const project = await f.createProject(owner.cookie);

  const expectations: readonly { path: string; cacheControl: string; corp?: string }[] = [
    { path: '/toolbar.js', cacheControl: 'public, max-age=0, must-revalidate' },
    { path: '/styles.css', cacheControl: 'public, max-age=0, must-revalidate' },
    { path: '/embed.js', cacheControl: 'public, max-age=300', corp: 'cross-origin' },
    { path: '/embed-module.js', cacheControl: 'public, max-age=300', corp: 'cross-origin' },
    { path: '/icon.svg', cacheControl: 'public, max-age=86400' },
    {
      path: '/dashboard-assets/entry-abc.js',
      cacheControl: 'public, max-age=31536000, immutable',
    },
    {
      path: `/assets/${releaseVersion}/dashboard-assets/entry-abc.js`,
      cacheControl: 'public, max-age=31536000, immutable',
    },
    {
      path: '/dashboard-assets/toolbar-ui.js',
      cacheControl: 'public, max-age=0, must-revalidate',
    },
    {
      path: `/assets/${releaseVersion}/dashboard-assets/toolbar-ui.js`,
      cacheControl: 'public, max-age=31536000, immutable',
    },
  ];
  for (const item of expectations) {
    const first = await f.call(item.path);
    assert.equal(first.status, 200, item.path);
    assert.equal(first.headers.get('cache-control'), item.cacheControl, item.path);
    const etag = first.headers.get('etag');
    assert.match(etag ?? '', /^"[a-f0-9]{16}"$/, item.path);
    if (item.corp) {
      assert.equal(first.headers.get('cross-origin-resource-policy'), item.corp, item.path);
    }
    const cached = await f.call(item.path, { headers: { 'If-None-Match': etag ?? '' } });
    assert.equal(cached.status, 304, item.path);
    assert.equal(await cached.text(), '');
  }

  // Toolbar iframe shell does not request /icon.svg.
  const toolbar = await f.call(
    `/toolbar?project=${project.id}&origin=${encodeURIComponent(website)}`,
  );
  assert.equal(toolbar.status, 200);
  const toolbarHtml = await toolbar.text();
  assert.ok(!toolbarHtml.includes('/icon.svg'));
});

void test('API routes emit static compact CSP while HTML routes keep per-request nonce CSP', async (t) => {
  const f = fixture();
  t.after(() => {
    f.store.close();
  });
  const owner = await f.signup();
  const project = await f.createProject(owner.cookie);

  const expectedStaticCsp = "default-src 'none'; connect-src 'self'; frame-ancestors 'none'";
  for (const path of ['/health', '/api/config', '/api/me', '/api/projects']) {
    const res = await f.call(path, { cookie: owner.cookie });
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('content-security-policy'), expectedStaticCsp, path);
  }

  const pageA = await f.call('/');
  const pageB = await f.call('/');
  assert.equal(pageA.status, 200);
  const cspA = pageA.headers.get('content-security-policy') ?? '';
  const cspB = pageB.headers.get('content-security-policy') ?? '';
  assert.match(cspA, /script-src 'self' 'nonce-[A-Za-z0-9_-]+'/);
  assert.match(cspA, /style-src 'self' 'nonce-[A-Za-z0-9_-]+'/);
  assert.notEqual(cspA, cspB);

  const toolbar = await f.call(
    `/toolbar?project=${project.id}&origin=${encodeURIComponent(website)}`,
  );
  const toolbarCsp = toolbar.headers.get('content-security-policy') ?? '';
  assert.match(toolbarCsp, /style-src 'self' 'nonce-[A-Za-z0-9_-]+'/);
  assert.ok(toolbarCsp.includes(`frame-ancestors ${website}`));
});

void test('read-only JSON APIs support ETag, weak If-None-Match 304, Vary, and invalidate on mutation', async (t) => {
  const f = fixture();
  t.after(() => {
    f.store.close();
  });
  const owner = await f.signup();
  const project = await f.createProject(owner.cookie);
  const thread = await f.createThread(owner.cookie, project.id, 'Initial feedback');

  const endpoints = [
    { path: '/api/config', authScoped: false },
    { path: `/api/embed/${project.id}?origin=${encodeURIComponent(website)}`, authScoped: false },
    { path: '/api/me', authScoped: true },
    { path: '/api/projects', authScoped: true },
    { path: `/api/projects/${project.id}/threads`, authScoped: true },
    { path: `/api/threads/${thread.id}`, authScoped: true },
    { path: `/api/projects/${project.id}/members`, authScoped: true },
    { path: `/api/projects/${project.id}/credentials`, authScoped: true },
  ];

  for (const endpoint of endpoints) {
    const first = await f.call(endpoint.path, { cookie: owner.cookie });
    assert.equal(first.status, 200, endpoint.path);
    assert.equal(first.headers.get('cache-control'), 'private, no-cache', endpoint.path);
    const etag = first.headers.get('etag');
    assert.match(etag ?? '', /^"[a-f0-9]{16}"$/, endpoint.path);
    if (endpoint.authScoped) {
      assert.equal(first.headers.get('vary'), 'Origin, Cookie, Authorization', endpoint.path);
    }

    // Weak ETag + comma-separated If-None-Match hits 304.
    const cached = await f.call(endpoint.path, {
      cookie: owner.cookie,
      headers: { 'If-None-Match': `"0000000000000000", W/${etag ?? ''}` },
    });
    assert.equal(cached.status, 304, endpoint.path);
    assert.equal(await cached.text(), '');
  }

  // Emoji dataset also honors If-None-Match -> 304.
  const emoji = await f.call('/api/emoji-data/v1/en/messages.json');
  assert.equal(emoji.status, 200);
  const emojiCached = await f.call('/api/emoji-data/v1/en/messages.json', {
    headers: { 'If-None-Match': emoji.headers.get('etag') ?? '' },
  });
  assert.equal(emojiCached.status, 304);

  // Mutating data changes the ETag and returns 200 even with the old If-None-Match.
  const before = await f.call(`/api/threads/${thread.id}`, { cookie: owner.cookie });
  const oldEtag = before.headers.get('etag') ?? '';
  const reply = await f.call(`/api/threads/${thread.id}/messages`, {
    method: 'POST',
    cookie: owner.cookie,
    body: { body: 'Follow-up note' },
  });
  assert.equal(reply.status, 201);
  const after = await f.call(`/api/threads/${thread.id}`, {
    cookie: owner.cookie,
    headers: { 'If-None-Match': oldEtag },
  });
  assert.equal(after.status, 200);
  assert.notEqual(after.headers.get('etag'), oldEtag);
});

void test('GET /api/projects/:id/threads supports slim events=0 and jobs=0 params and /api/projects includes openThreadCount', async (t) => {
  const f = fixture();
  t.after(() => {
    f.store.close();
  });
  const owner = await f.signup();
  const projectA = await f.createProject(owner.cookie, 'Alpha');
  const projectB = await f.createProject(owner.cookie, 'Beta');

  const projectsSchema = z.object({
    projects: z.array(
      projectSchema.extend({ role: z.string(), openThreadCount: z.number().int() }),
    ),
  });

  // Initially 0 open threads in both projects.
  const initial = projectsSchema.parse(
    await (await f.call('/api/projects', { cookie: owner.cookie })).json(),
  );
  assert.equal(initial.projects.find((p) => p.id === projectA.id)?.openThreadCount, 0);
  assert.equal(initial.projects.find((p) => p.id === projectB.id)?.openThreadCount, 0);

  // Create two open threads in projectA and one in projectB, then resolve one in projectA.
  const thread1 = await f.createThread(owner.cookie, projectA.id, 'Open one');
  await f.createThread(owner.cookie, projectA.id, 'Open two');
  await f.createThread(owner.cookie, projectB.id, 'Beta open');
  const resolved = await f.call(`/api/threads/${thread1.id}`, {
    method: 'PATCH',
    cookie: owner.cookie,
    body: { status: 'resolved' },
  });
  assert.equal(resolved.status, 200);

  const updated = projectsSchema.parse(
    await (await f.call('/api/projects', { cookie: owner.cookie })).json(),
  );
  assert.equal(updated.projects.find((p) => p.id === projectA.id)?.openThreadCount, 1);
  assert.equal(updated.projects.find((p) => p.id === projectB.id)?.openThreadCount, 1);

  // Default threads endpoint preserves full shape.
  const full = z
    .object({
      threads: z.array(threadSchema),
      jobs: z.array(z.unknown()),
      nextBefore: z.number().nullable(),
      events: z.array(z.unknown()),
      cursor: z.number(),
    })
    .parse(
      await (await f.call(`/api/projects/${projectA.id}/threads`, { cookie: owner.cookie })).json(),
    );
  assert.equal(full.threads.length, 2);
  assert.ok(full.events.length > 0);

  // Slim query params omit events/cursor and jobs respectively.
  const slimRes = await f.call(`/api/projects/${projectA.id}/threads?events=0&jobs=0`, {
    cookie: owner.cookie,
  });
  assert.equal(slimRes.status, 200);
  const slimBody: unknown = await slimRes.json();
  const slim = z
    .object({
      threads: z.array(threadSchema),
      nextBefore: z.number().nullable(),
    })
    .strict()
    .parse(slimBody);
  assert.equal(slim.threads.length, 2);

  // Batched openThreadCounts handles >100 project IDs safely below D1's 100-parameter limit.
  const manyIds = Array.from({ length: 120 }, (_, i) => `proj-extra-${i}`);
  manyIds.push(projectA.id, projectB.id);
  const batched = await f.store.openThreadCounts(manyIds);
  assert.equal(batched.get(projectA.id), 1);
  assert.equal(batched.get(projectB.id), 1);
});

void test('vercel-proxy forwards If-None-Match and If-Modified-Since and returns 304 cleanly', async (t) => {
  const { default: proxy } = await import('../src/server/vercel-proxy.js');
  const secret = token();
  const previousSecret = process.env.FEEDBACK_PROXY_SECRET;
  const previousOrigin = process.env.FEEDBACK_API_ORIGIN;
  const previousService = process.env.FEEDBACK_URL;
  const previousLegacy = process.env.FEEDBACK_PREVIOUS_URL;

  const backend = new Hono();
  const etag = '"1234567890abcdef"';
  let activeOrigin = '';
  let sawIfModifiedSince: string | undefined;
  backend.get('/health', async (c) => {
    assert.equal(await verifiedProxyIp(c.req.raw, secret), '203.0.113.44');
    return c.json({ ok: true, assetVersion: null, serviceOrigin: activeOrigin });
  });
  backend.get('/api/config', async (c) => {
    assert.equal(await verifiedProxyIp(c.req.raw, secret), '203.0.113.44');
    sawIfModifiedSince = c.req.header('if-modified-since');
    c.header('ETag', etag);
    c.header('Cache-Control', 'private, no-cache');
    if (c.req.header('if-none-match') === etag) return c.body(null, 304);
    return c.json({ url: activeOrigin });
  });
  const api = serve({ fetch: backend.fetch, port: 0, hostname: '127.0.0.1' });
  await once(api, 'listening');
  process.env.FEEDBACK_API_ORIGIN = `http://127.0.0.1:${z.object({ port: z.number() }).parse(api.address()).port}`;
  process.env.FEEDBACK_PROXY_SECRET = secret;

  const server = createServer((req, res) => {
    req.headers['x-vercel-forwarded-for'] = '203.0.113.44';
    void proxy(req, res);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => {
    server.close();
    api.close();
    if (previousLegacy === undefined) delete process.env.FEEDBACK_PREVIOUS_URL;
    else process.env.FEEDBACK_PREVIOUS_URL = previousLegacy;
    if (previousService === undefined) delete process.env.FEEDBACK_URL;
    else process.env.FEEDBACK_URL = previousService;
    if (previousSecret === undefined) delete process.env.FEEDBACK_PROXY_SECRET;
    else process.env.FEEDBACK_PROXY_SECRET = previousSecret;
    if (previousOrigin === undefined) delete process.env.FEEDBACK_API_ORIGIN;
    else process.env.FEEDBACK_API_ORIGIN = previousOrigin;
  });

  const proxyOrigin = `http://127.0.0.1:${z.object({ port: z.number() }).parse(server.address()).port}`;
  activeOrigin = proxyOrigin;
  process.env.FEEDBACK_URL = proxyOrigin;
  process.env.FEEDBACK_PREVIOUS_URL = proxyOrigin;

  const first = await fetch(`${proxyOrigin}/api/config`);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('etag'), etag);

  const ims = 'Wed, 21 Oct 2026 07:28:00 GMT';
  const conditional = await fetch(`${proxyOrigin}/api/config`, {
    headers: { 'If-None-Match': etag, 'If-Modified-Since': ims },
  });
  assert.equal(conditional.status, 304);
  assert.equal(conditional.headers.get('etag'), etag);
  assert.equal(await conditional.text(), '');
  assert.equal(sawIfModifiedSince, ims);
});

void test('demo.html compaction reduces size while preserving script, styles, and ETag/304 caching', async () => {
  const source = await readFile('public/demo.html', 'utf8');
  const compacted = compactDemoHtml(source);
  assert.ok(compacted.length < source.length * 0.85, 'Expected >=15% compaction on demo.html');
  assert.ok(compacted.includes("script.src = '__FEEDBACK_URL__/embed.js';"));
  assert.ok(compacted.includes('calc(50% - 40px)'));
  assert.ok(compacted.includes('data-feedback-id="hero-heading"'));

  const cache = new Map<string, { body: string; etag: string }>();
  const first = demoResponse(
    new Request('https://example.invalid/example'),
    compacted,
    origin,
    cache,
  );
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'public, max-age=300');
  const etag = first.headers.get('etag');
  assert.match(etag ?? '', /^"[a-f0-9]{16}"$/);
  const body = await first.text();
  assert.ok(body.includes(`${origin}/embed.js`));
  assert.ok(!body.includes('__FEEDBACK_URL__'));

  const cached = demoResponse(
    new Request('https://example.invalid/example', {
      headers: { 'If-None-Match': `W/${etag ?? ''}` },
    }),
    compacted,
    origin,
    cache,
  );
  assert.equal(cached.status, 304);
  assert.equal(await cached.text(), '');
});
