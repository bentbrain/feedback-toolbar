import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { z } from 'zod';
import { createConnectionStore } from '../src/browser/connection-store.js';
import { ConnectionError, exchangeConnection, revokeConnection } from '../src/browser/oauth.js';
import type { Connection } from '../src/browser/oauth.js';
import { installStorage } from './browser-storage.js';

interface Reply {
  status: number;
  body: unknown;
  delay?: number;
}

// A local OAuth endpoint that records each form request and answers from a queue.
async function oauthServer(t: TestContext) {
  const requests: { path: string; form: URLSearchParams }[] = [];
  const replies: Reply[] = [];
  const api = new Hono();
  const handle = (path: string) =>
    api.post(path, async (c) => {
      requests.push({ path, form: new URLSearchParams(await c.req.text()) });
      const reply = replies.shift() ?? { status: 500, body: { error: 'server_error' } };
      if (reply.delay) await new Promise((resolve) => setTimeout(resolve, reply.delay));
      return new Response(JSON.stringify(reply.body), {
        status: reply.status,
        headers: { 'Content-Type': 'application/json' },
      });
    });
  handle('/api/auth/oauth2/token');
  handle('/api/auth/oauth2/revoke');
  const server = serve({ fetch: api.fetch, port: 0, hostname: '127.0.0.1' });
  t.after(() => {
    server.close();
  });
  await once(server, 'listening');
  const port = z.object({ port: z.number() }).parse(server.address()).port;
  return { origin: `http://127.0.0.1:${port}`, requests, replies };
}

const user = {
  id: 'user-1',
  name: 'Owner',
  email: 'owner@example.invalid',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const tokens = (suffix: string, extra: Record<string, unknown> = {}) => ({
  status: 200,
  body: {
    access_token: `access-${suffix}`,
    refresh_token: `refresh-${suffix}`,
    expires_in: 900,
    ...extra,
  },
});

function connection(expiresAt: number, suffix = 'original'): Connection {
  return {
    token: `access-${suffix}`,
    refreshToken: `refresh-${suffix}`,
    clientId: 'client-1',
    expiresAt,
    user,
  };
}

void test('token exchange sends the right grant and classifies OAuth responses', async (t) => {
  const { origin, requests, replies } = await oauthServer(t);

  replies.push(tokens('device', { user }));
  const before = Date.now();
  const result = await exchangeConnection(origin, 'client-1', { deviceCode: 'device-code' });
  assert.equal(result.pending, false);
  const granted = result.connection;
  assert.ok(granted);
  assert.equal(granted.token, 'access-device');
  assert.equal(granted.refreshToken, 'refresh-device');
  assert.equal(granted.clientId, 'client-1');
  assert.deepEqual(granted.user, user);
  assert.ok(granted.expiresAt >= before + 900_000);
  const device = requests[0]?.form;
  assert.equal(device?.get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code');
  assert.equal(device.get('device_code'), 'device-code');
  assert.equal(device.get('client_id'), 'client-1');
  assert.equal(device.get('resource'), `${origin}/api`);

  replies.push(tokens('refreshed'));
  const refreshed = await exchangeConnection(origin, 'client-1', { refreshToken: 'refresh-x' });
  assert.equal(refreshed.connection?.user, undefined);
  assert.equal(requests[1]?.form.get('grant_type'), 'refresh_token');
  assert.equal(requests[1].form.get('refresh_token'), 'refresh-x');
  assert.equal(requests[1].form.has('device_code'), false);

  // Device polling keeps waiting, and slows down when asked to.
  replies.push({ status: 400, body: { error: 'authorization_pending' } });
  assert.deepEqual(await exchangeConnection(origin, 'c', { deviceCode: 'd' }), {
    pending: true,
    slowDown: false,
  });
  replies.push({ status: 400, body: { error: 'slow_down' } });
  assert.deepEqual(await exchangeConnection(origin, 'c', { deviceCode: 'd' }), {
    pending: true,
    slowDown: true,
  });
  replies.push({ status: 429, body: { error: 'Too many requests.' } });
  assert.deepEqual(await exchangeConnection(origin, 'c', { deviceCode: 'd' }), {
    pending: true,
    slowDown: true,
  });

  // Rejected grants end the connection; outages and server errors can be retried.
  const failures: [Reply, string, boolean][] = [
    [
      { status: 400, body: { error: 'invalid_grant', error_description: 'Grant was revoked.' } },
      'Grant was revoked.',
      true,
    ],
    [{ status: 401, body: { error: 'invalid_client' } }, 'invalid_client', true],
    [{ status: 403, body: { unexpected: true } }, 'Connection failed. Try again.', true],
    [{ status: 400, body: { error: 'temporarily_unavailable' } }, 'temporarily_unavailable', false],
    [{ status: 400, body: { error: 'server_error' } }, 'server_error', false],
    [{ status: 503, body: { error: 'invalid_grant' } }, 'invalid_grant', false],
  ];
  for (const [reply, message, terminal] of failures) {
    replies.push(reply);
    await assert.rejects(
      exchangeConnection(origin, 'c', { refreshToken: 'r' }),
      (error: unknown) =>
        error instanceof ConnectionError &&
        error.message === message &&
        error.terminal === terminal,
      JSON.stringify(reply),
    );
  }

  await assert.rejects(exchangeConnection('http://example.com', 'c', { refreshToken: 'r' }));
});

void test('revocation sends the refresh token and reports failures', async (t) => {
  const { origin, requests, replies } = await oauthServer(t);
  replies.push({ status: 200, body: {} });
  await revokeConnection(origin, 'client-1', 'refresh-1');
  assert.equal(requests[0]?.path, '/api/auth/oauth2/revoke');
  assert.equal(requests[0].form.get('token'), 'refresh-1');
  assert.equal(requests[0].form.get('token_type_hint'), 'refresh_token');
  assert.equal(requests[0].form.get('client_id'), 'client-1');
  replies.push({ status: 500, body: {} });
  await assert.rejects(revokeConnection(origin, 'client-1', 'refresh-1'), /could not be revoked/);
});

void test('copied tabs share one stored grant and rotate it exactly once', async (t) => {
  const storage = installStorage();
  t.after(() => {
    storage.restore();
  });
  const { origin, requests, replies } = await oauthServer(t);
  const key = 'feedback-embed:project-1:https://example.com';

  const first = createConnectionStore(key, origin);
  first.start(connection(Date.now() + 30_000));
  const pointer = storage.session.getItem(key);
  assert.match(pointer ?? '', /^[a-f0-9-]{36}$/);
  // The per-tab pointer is not a credential: the grant lives in shared storage.
  assert.doesNotMatch(JSON.stringify(storage.session), /refresh-/);
  assert.match(storage.local.getItem(`feedback-connection:${pointer}`) ?? '', /refresh-original/);

  // A second frame in a copied tab finds the same pointer and grant.
  const second = createConnectionStore(key, origin);
  assert.equal(second.read()?.refreshToken, 'refresh-original');

  // Both frames need a fresh token at once. Rotating refresh tokens allow only one exchange.
  replies.push({ ...tokens('rotated'), delay: 50 });
  const [a, b, c] = await Promise.all([first.current(), first.current(), second.current()]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.form.get('refresh_token'), 'refresh-original');
  for (const value of [a, b, c]) {
    assert.equal(value.token, 'access-rotated');
    assert.equal(value.refreshToken, 'refresh-rotated');
    // The server omits the user on refresh, so the known user is retained.
    assert.deepEqual(value.user, user);
  }
  assert.equal(second.read()?.refreshToken, 'refresh-rotated');

  // A token that is still fresh is reused without another exchange.
  assert.equal((await second.current()).token, 'access-rotated');
  assert.equal(requests.length, 1);
});

void test('expired, revoked and legacy grants require signing in again', async (t) => {
  const storage = installStorage();
  t.after(() => {
    storage.restore();
  });
  const { origin, replies } = await oauthServer(t);
  const key = 'feedback-embed:project-1:https://example.com';

  // A per-tab token copy from an older release and expired shared records are discarded.
  storage.session.setItem(key, 'legacy-token-copy');
  storage.local.setItem(
    'feedback-connection:00000000-0000-4000-8000-000000000000',
    JSON.stringify({ connection: connection(Date.now() + 60_000), expires: Date.now() - 1 }),
  );
  storage.local.setItem('feedback-connection:00000000-0000-4000-8000-000000000001', '{"bad":1}');
  storage.local.setItem('unrelated', 'kept');
  const store = createConnectionStore(key, origin);
  assert.equal(storage.session.getItem(key), null);
  assert.deepEqual(Object.keys(storage.local), ['unrelated']);
  await assert.rejects(
    store.current(),
    (error: unknown) => error instanceof ConnectionError && error.terminal,
  );

  store.start(connection(Date.now() - 1));
  replies.push({ status: 400, body: { error: 'invalid_grant' } });
  await assert.rejects(
    store.current(),
    (error: unknown) => error instanceof ConnectionError && error.terminal,
  );
});

void test('sign out revokes the grant and clears it even when revocation fails', async (t) => {
  const storage = installStorage();
  t.after(() => {
    storage.restore();
  });
  const { origin, requests, replies } = await oauthServer(t);
  const key = 'feedback-embed:project-1:https://example.com';

  const store = createConnectionStore(key, origin);
  store.start(connection(Date.now() + 600_000));
  replies.push({ status: 500, body: {} });
  await assert.rejects(store.signOut(), /could not be revoked/);
  assert.equal(requests[0]?.form.get('token'), 'refresh-original');
  assert.equal(store.read(), null);
  assert.equal(storage.session.getItem(key), null);
  assert.deepEqual(Object.keys(storage.local), []);
});

void test('unavailable storage keeps the grant in memory and never in a per-tab copy', async (t) => {
  const storage = installStorage();
  t.after(() => {
    storage.restore();
  });
  const { origin } = await oauthServer(t);
  const key = 'feedback-embed:project-1:https://example.com';

  storage.local.failWrites(true);
  const store = createConnectionStore(key, origin);
  store.start(connection(Date.now() + 600_000));
  assert.equal(store.read()?.refreshToken, 'refresh-original');
  assert.equal((await store.current()).token, 'access-original');
  assert.deepEqual(Object.keys(storage.session), []);
  assert.deepEqual(Object.keys(storage.local), []);

  // Storage that fails only when the grant is written also falls back to memory.
  storage.local.failWrites(false);
  const later = createConnectionStore(`${key}:later`, origin);
  storage.local.failWrites(true);
  later.start(connection(Date.now() + 600_000, 'later'));
  assert.equal(later.read()?.refreshToken, 'refresh-later');
  assert.equal(storage.session.getItem(`${key}:later`), null);
});
