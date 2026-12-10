import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createApp } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import { token } from '../src/server/security.js';
import { projectSchema } from '../src/shared/models.js';
import {
  createGatekeeper,
  hasStoredConnection,
  isSafeAssetHref,
  parseBootConfig,
  parseSessionPayload,
  type InitialSession,
  type ToolbarBootContext,
} from '../src/browser/toolbar-boot.js';

const service = 'http://localhost:4310';
const website = 'http://localhost:4311';

async function createToolbarProject(name: string, assetVersion?: string) {
  const store = new Store(':memory:');
  const app = createApp({ store, url: service, demoUrl: website, assetVersion });
  const signup = await app.request(`${service}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-feedback-client-ip': '127.0.0.1' },
    body: JSON.stringify({
      name: 'Owner',
      email: `${token()}@example.invalid`,
      password: token(),
    }),
  });
  assert.equal(signup.status, 200);
  const cookie = signup.headers
    .getSetCookie()
    .map((entry) => entry.split(';')[0])
    .join('; ');
  const created = await app.request(`${service}/api/projects`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-feedback-client-ip': '127.0.0.1',
      Origin: service,
      Cookie: cookie,
    },
    body: JSON.stringify({
      name,
      origins: [website],
      theme: { mode: 'dark', accent: '#788468', radius: 'soft' },
    }),
  });
  assert.equal(created.status, 201);
  const project = z.object({ project: projectSchema }).parse(await created.json()).project;
  return { store, app, project };
}

void test('/toolbar omits eager stylesheet, inlines escaped boot JSON, and preserves CSP', async () => {
  const version = 'a'.repeat(40);
  const maliciousName = 'Team </script><script>alert(1)</script> & Co';
  const { store, app, project } = await createToolbarProject(maliciousName, version);
  try {
    const response = await app.request(
      `${service}/toolbar?project=${project.id}&origin=${encodeURIComponent(website)}`,
      { headers: { 'x-feedback-client-ip': '127.0.0.1' } },
    );
    assert.equal(response.status, 200);
    const csp = response.headers.get('content-security-policy') ?? '';
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, new RegExp(`frame-ancestors ${website}`));
    const html = await response.text();
    assert.equal(html.includes('<link rel="stylesheet"'), false);
    assert.equal(html.includes('</script><script>alert(1)'), false);
    assert.equal(html.includes(`/assets/${version}/toolbar.js`), true);
    const match = /<script type="application\/json" id="feedback-boot">([^<]+)<\/script>/.exec(
      html,
    );
    assert.ok(match?.[1], 'Boot JSON script tag missing');
    const config = parseBootConfig(match[1]);
    assert.equal(config.stylesHref, `/assets/${version}/styles.css`);
    assert.equal(config.appHref, `/assets/${version}/dashboard-assets/toolbar-ui.js`);
    assert.deepEqual(config.project, {
      id: project.id,
      name: maliciousName,
      theme: project.theme,
    });
  } finally {
    store.close();
  }
});

void test('parseBootConfig and isSafeAssetHref reject unsafe cross-origin asset URLs', () => {
  assert.equal(isSafeAssetHref('/styles.css'), true);
  assert.equal(isSafeAssetHref('/assets/deadbeef/dashboard-assets/toolbar-ui.js'), true);
  assert.equal(isSafeAssetHref('//evil.example/toolbar.js'), false);
  assert.equal(isSafeAssetHref('https://evil.example/toolbar.js'), false);
  assert.equal(isSafeAssetHref('javascript:alert(1)'), false);

  const fallback = parseBootConfig(
    JSON.stringify({
      stylesHref: 'https://evil.example/styles.css',
      appHref: '//evil.example/toolbar-ui.js',
      project: { id: 'prj_1', name: 'Bad', theme: { mode: 'invalid' } },
    }),
  );
  assert.equal(fallback.stylesHref, '/styles.css');
  assert.equal(fallback.appHref, '/dashboard-assets/toolbar-ui.js');
  assert.equal(fallback.project, undefined);
});

void test('hasStoredConnection validates pointer, expiry, and storage failures safely', () => {
  const uuid = '12345678-1234-1234-1234-1234567890ab';
  const sessionMap = new Map<string, string>([[`feedback-embed:prj_1:${website}`, uuid]]);
  const localMap = new Map<string, string>([
    [
      `feedback-connection:${uuid}`,
      JSON.stringify({ connection: { token: 't' }, expires: 20_000 }),
    ],
  ]);
  const session = { getItem: (key: string) => sessionMap.get(key) ?? null };
  const local = { getItem: (key: string) => localMap.get(key) ?? null };

  assert.equal(hasStoredConnection('prj_1', website, session, local, 10_000), true);
  assert.equal(hasStoredConnection('prj_1', website, session, local, 20_000), false);
  assert.equal(hasStoredConnection('prj_other', website, session, local, 10_000), false);

  const throwing = {
    getItem: () => {
      throw new Error('SecurityError');
    },
  };
  assert.equal(hasStoredConnection('prj_1', website, throwing, local, 10_000), false);
});

void test('parseSessionPayload accepts valid embed sessions and rejects malformed data', () => {
  const user = {
    id: 'usr_1',
    name: 'Alex',
    email: 'alex@example.invalid',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  assert.deepEqual(parseSessionPayload({ kind: 'embed', user }), user);
  assert.equal(parseSessionPayload({ kind: 'session', user }), null);
  assert.equal(parseSessionPayload({ kind: 'embed', user: { id: 'usr_1' } }), null);
});

void test('gatekeeper keeps anonymous guests gated with bounded backoff and boots on later login', async () => {
  let visible = true;
  let currentTime = 1_000;
  let probes = 0;
  let session: InitialSession = { status: 'unavailable', user: null };
  const mounted: ToolbarBootContext[] = [];
  const timers: { callback: () => void; ms: number; cancelled: boolean }[] = [];

  const gatekeeper = createGatekeeper({
    connectRequested: false,
    hasConnection: () => false,
    probeSession: () => {
      probes++;
      return Promise.resolve(session);
    },
    mountUi: (context) => {
      mounted.push(context);
      return Promise.resolve();
    },
    isVisible: () => visible,
    backoffMs: [5_000, 15_000],
    focusCooldownMs: 1_000,
    now: () => currentTime,
    scheduleTimer: (callback, ms) => {
      const entry = { callback, ms, cancelled: false };
      timers.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
  });

  gatekeeper.start();
  await Promise.resolve();
  assert.equal(probes, 1);
  assert.equal(mounted.length, 0);
  assert.equal(timers.length, 1);
  assert.equal(timers[0]?.ms, 5_000);

  // Fire retry #1 while visible (still guest)
  currentTime += 5_000;
  const firstTimer = timers[0];
  assert.ok(firstTimer);
  firstTimer.callback();
  await Promise.resolve();
  assert.equal(probes, 2);
  assert.equal(mounted.length, 0);
  assert.equal(timers.length, 2);
  assert.equal(timers[1]?.ms, 15_000);

  // Fire retry #2 while hidden — must skip network probe!
  visible = false;
  const secondTimer = timers[1];
  assert.ok(secondTimer);
  secondTimer.callback();
  await Promise.resolve();
  assert.equal(probes, 2);
  assert.equal(timers.length, 2);

  // User signs in on another tab and returns (visibilitychange/focus)
  visible = true;
  currentTime += 2_000;
  const user = {
    id: 'usr_1',
    name: 'Reviewer',
    email: 'reviewer@example.invalid',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  session = { status: 'available', user };
  gatekeeper.onFocusOrVisible();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(probes, 3);
  assert.equal(mounted.length, 1);
  assert.deepEqual(mounted[0]?.initialSession, { status: 'available', user });
  assert.equal(gatekeeper.isMounted(), true);
});

void test('gatekeeper buffers early messages and boots immediately on feedback:connect', async () => {
  let probes = 0;
  const mounted: ToolbarBootContext[] = [];
  const gatekeeper = createGatekeeper({
    connectRequested: false,
    hasConnection: () => false,
    probeSession: () => {
      probes++;
      return Promise.resolve({ status: 'unavailable', user: null });
    },
    mountUi: (context) => {
      mounted.push(context);
      return Promise.resolve();
    },
    isVisible: () => true,
    backoffMs: [],
  });

  gatekeeper.start();
  await Promise.resolve();
  assert.equal(probes, 1);
  assert.equal(mounted.length, 0);

  const first = new MessageEvent('message', {
    origin: website,
    data: { type: 'feedback:system-theme', systemMode: 'dark' },
  });
  const second = new MessageEvent('message', {
    origin: website,
    data: { type: 'feedback:connect' },
  });
  gatekeeper.handleMessage(first);
  assert.equal(mounted.length, 0);
  gatekeeper.handleMessage(second);
  await Promise.resolve();
  assert.equal(mounted.length, 1);
  assert.equal(mounted[0]?.initialConnecting, true);

  const replayed: unknown[] = [];
  const context = mounted[0];
  assert.ok(context);
  context.subscribeMessages((event) => {
    replayed.push(event.data);
  });
  assert.deepEqual(replayed, [
    { type: 'feedback:system-theme', systemMode: 'dark' },
    { type: 'feedback:connect' },
  ]);

  const live = new MessageEvent('message', {
    origin: website,
    data: { type: 'feedback:navigation', url: `${website}/next` },
  });
  gatekeeper.handleMessage(live);
  assert.equal(replayed.length, 3);
  assert.deepEqual(replayed[2], { type: 'feedback:navigation', url: `${website}/next` });
});

void test('gatekeeper boots immediately without probing when connect=1 or stored connection exists', async () => {
  let probes = 0;
  let mounts = 0;
  const gatekeeper = createGatekeeper({
    connectRequested: false,
    hasConnection: () => true,
    probeSession: () => {
      probes++;
      return Promise.resolve({ status: 'unavailable', user: null });
    },
    mountUi: () => {
      mounts++;
      return Promise.resolve();
    },
    isVisible: () => true,
  });

  gatekeeper.start();
  await Promise.resolve();
  assert.equal(probes, 0);
  assert.equal(mounts, 1);
});
