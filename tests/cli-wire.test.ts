import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import { bindingKey, client } from '../src/cli/client.js';
import { defaultTheme, projectSchema } from '../src/shared/models.js';

const execFileAsync = promisify(execFile);
const itemAt = <T>(items: T[], index: number): T => {
  const item = items[index];
  assert.ok(item, `Expected item at index ${index}`);
  return item;
};

void test(
  'client omits Content-Type on GET, revalidates via If-None-Match LRU cache, and invalidates on mutations',
  { timeout: 15_000 },
  async (t) => {
    const workspace = await mkdtemp(join(tmpdir(), 'feedback-wire-client-'));
    t.after(() => rm(workspace, { recursive: true, force: true }));

    const seen: {
      method: string;
      path: string;
      contentType: string | undefined;
      ifNoneMatch: string | undefined;
    }[] = [];
    let version = 1;
    let sendEtag = true;

    const api = new Hono();
    api.get('/api/item', (c) => {
      seen.push({
        method: c.req.method,
        path: c.req.path,
        contentType: c.req.header('content-type'),
        ifNoneMatch: c.req.header('if-none-match'),
      });
      if (!sendEtag) return c.json({ version, nested: { value: 'no-etag' } });
      const etag = `"v${version}"`;
      if (c.req.header('if-none-match') === etag) {
        c.header('ETag', etag);
        return c.body(null, 304);
      }
      c.header('ETag', etag);
      return c.json({ version, nested: { value: `payload-${version}` } });
    });
    api.post('/api/item', async (c) => {
      seen.push({
        method: c.req.method,
        path: c.req.path,
        contentType: c.req.header('content-type'),
        ifNoneMatch: c.req.header('if-none-match'),
      });
      const body: unknown = await c.req.json();
      version++;
      return c.json({ ok: true, body });
    });
    api.get('/api/lru/:index', (c) => {
      const index = c.req.param('index');
      seen.push({
        method: c.req.method,
        path: c.req.path,
        contentType: c.req.header('content-type'),
        ifNoneMatch: c.req.header('if-none-match'),
      });
      const etag = `"lru-${index}"`;
      if (c.req.header('if-none-match') === etag) {
        c.header('ETag', etag);
        return c.body(null, 304);
      }
      c.header('ETag', etag);
      return c.json({ index: Number(index) });
    });

    const server = serve({ fetch: api.fetch, port: 0, hostname: '127.0.0.1' });
    t.after(() => {
      server.close();
    });
    await once(server, 'listening');
    const port = z.object({ port: z.number() }).parse(server.address()).port;
    const origin = `http://127.0.0.1:${port}`;

    const previousToken = process.env.FEEDBACK_TOKEN;
    process.env.FEEDBACK_TOKEN = 'wire-test-token';
    t.after(() => {
      if (previousToken === undefined) delete process.env.FEEDBACK_TOKEN;
      else process.env.FEEDBACK_TOKEN = previousToken;
    });

    const connection = await client({ server: origin, workspace });

    const itemSchema = z.object({ version: z.number(), nested: z.object({ value: z.string() }) });
    const first = itemSchema.parse(await connection.api('/api/item'));
    assert.equal(first.version, 1);
    assert.equal(first.nested.value, 'payload-1');
    assert.equal(itemAt(seen, 0).contentType, undefined);
    assert.equal(itemAt(seen, 0).ifNoneMatch, undefined);

    // Mutating the returned object must not corrupt the cached payload.
    first.nested.value = 'mutated';

    const second = itemSchema.parse(await connection.api('/api/item'));
    assert.equal(second.version, 1);
    assert.equal(second.nested.value, 'payload-1');
    assert.equal(itemAt(seen, 1).contentType, undefined);
    assert.equal(itemAt(seen, 1).ifNoneMatch, '"v1"');

    // Mutation sets Content-Type and invalidates the ETag cache.
    await connection.api('/api/item', { method: 'POST', body: { update: true } });
    assert.equal(itemAt(seen, 2).contentType, 'application/json');

    const third = itemSchema.parse(await connection.api('/api/item'));
    assert.equal(third.version, 2);
    assert.equal(itemAt(seen, 3).contentType, undefined);
    assert.equal(itemAt(seen, 3).ifNoneMatch, undefined);

    // Server responding 200 without ETag works identically and clears prior entry.
    sendEtag = false;
    const fourth = itemSchema.parse(await connection.api('/api/item'));
    assert.equal(fourth.nested.value, 'no-etag');
    assert.equal(itemAt(seen, 4).ifNoneMatch, '"v2"');

    const fifth = itemSchema.parse(await connection.api('/api/item'));
    assert.equal(fifth.nested.value, 'no-etag');
    assert.equal(itemAt(seen, 5).ifNoneMatch, undefined);

    // Bounded LRU (max 64 entries): touching entry 0 keeps it warm while evicting entry 1.
    for (let i = 0; i < 64; i++) {
      const entry = z.object({ index: z.number() }).parse(await connection.api(`/api/lru/${i}`));
      assert.equal(entry.index, i);
    }
    seen.length = 0;
    await connection.api('/api/lru/0');
    assert.equal(itemAt(seen, 0).ifNoneMatch, '"lru-0"');

    await connection.api('/api/lru/64');
    seen.length = 0;
    await connection.api('/api/lru/0');
    await connection.api('/api/lru/1');
    assert.equal(itemAt(seen, 0).ifNoneMatch, '"lru-0"');
    assert.equal(itemAt(seen, 1).ifNoneMatch, undefined);
  },
);

void test(
  'MCP outputs compact JSON, omits default cursor query param, and reuses ETag cache across tool calls',
  { timeout: 20_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'feedback-wire-mcp-'));
    const config = join(directory, 'private-config');
    await mkdir(config, { mode: 0o700 });
    t.after(() => rm(directory, { recursive: true, force: true }));

    const projectId = 'prj_0123456789abcdef';
    const requests: {
      method: string;
      url: string;
      contentType: string | undefined;
      ifNoneMatch: string | undefined;
    }[] = [];
    let threadRevision = 1;

    const api = new Hono();
    api.get(`/api/projects/${projectId}/threads`, (c) => {
      const parsed = new URL(c.req.url);
      requests.push({
        method: c.req.method,
        url: `${parsed.pathname}${parsed.search}`,
        contentType: c.req.header('content-type'),
        ifNoneMatch: c.req.header('if-none-match'),
      });
      const etag = `"threads-${threadRevision}"`;
      if (c.req.header('if-none-match') === etag) {
        c.header('ETag', etag);
        return c.body(null, 304);
      }
      c.header('ETag', etag);
      return c.json({
        threads: [
          {
            id: 'thread-1',
            revision: threadRevision,
            messages: [{ id: 'm1', body: 'Compact MCP JSON check.' }],
          },
        ],
        jobs: [],
        nextBefore: null,
        events: [],
        cursor: 0,
      });
    });
    api.post('/api/threads/thread-1/messages', async (c) => {
      const parsed = new URL(c.req.url);
      requests.push({
        method: c.req.method,
        url: `${parsed.pathname}${parsed.search}`,
        contentType: c.req.header('content-type'),
        ifNoneMatch: c.req.header('if-none-match'),
      });
      const input = z.object({ body: z.string() }).parse(await c.req.json());
      threadRevision++;
      return c.json({ thread: { id: 'thread-1', revision: threadRevision, lastBody: input.body } });
    });

    const server = serve({ fetch: api.fetch, port: 0, hostname: '127.0.0.1' });
    t.after(() => {
      server.close();
    });
    await once(server, 'listening');
    const port = z.object({ port: z.number() }).parse(server.address()).port;
    const origin = `http://127.0.0.1:${port}`;

    await writeFile(
      join(directory, '.feedback-toolbar.json'),
      JSON.stringify({ server: origin, projectId }),
    );
    await writeFile(
      join(config, 'credentials.json'),
      JSON.stringify({
        [bindingKey(origin, projectId, directory)]: {
          token: 'fta_wire_test',
          expiresAt: Date.now() + 600_000,
        },
      }),
      { mode: 0o600 },
    );

    const harness = new Client({ name: 'wire-test-harness', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        '--import',
        'tsx',
        resolve('src/cli/main.ts'),
        'mcp',
        '--agent',
        '--workspace',
        directory,
      ],
      cwd: resolve('.'),
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: directory,
        FEEDBACK_CONFIG_DIR: config,
      },
      stderr: 'pipe',
    });
    t.after(() => harness.close());
    await harness.connect(transport);

    const callTool = async (name: string, args: Record<string, unknown> = {}) => {
      const result = z
        .object({
          content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
          isError: z.boolean().optional(),
        })
        .parse(await harness.callTool({ name, arguments: args }));
      const content = result.content[0];
      assert.ok(content);
      assert.equal(result.isError ?? false, false);
      return content.text;
    };

    const firstText = await callTool('list_threads');
    const parsedFirst: unknown = JSON.parse(firstText);
    assert.equal(firstText, JSON.stringify(parsedFirst));
    assert.ok(!firstText.includes('\n  '));
    assert.equal(itemAt(requests, 0).url, `/api/projects/${projectId}/threads`);
    assert.equal(itemAt(requests, 0).contentType, undefined);
    assert.equal(itemAt(requests, 0).ifNoneMatch, undefined);

    // Second list_threads call uses If-None-Match and receives cached payload on 304.
    const secondText = await callTool('list_threads');
    assert.equal(secondText, firstText);
    assert.equal(itemAt(requests, 1).url, `/api/projects/${projectId}/threads`);
    assert.equal(itemAt(requests, 1).ifNoneMatch, '"threads-1"');

    // Explicit query params are forwarded cleanly without injecting cursor=0 when omitted.
    await callTool('list_threads', { before: 12 });
    assert.equal(itemAt(requests, 2).url, `/api/projects/${projectId}/threads?before=12`);

    await callTool('list_threads', { cursor: 7, before: 20 });
    assert.equal(itemAt(requests, 3).url, `/api/projects/${projectId}/threads?cursor=7&before=20`);

    // Mutation sends Content-Type and invalidates the cached list_threads response.
    const replyText = await callTool('reply_to_thread', {
      threadId: 'thread-1',
      body: 'Updated',
    });
    assert.equal(replyText, JSON.stringify(JSON.parse(replyText)));
    assert.equal(itemAt(requests, 4).contentType, 'application/json');

    const afterMutation = await callTool('list_threads');
    assert.equal(itemAt(requests, 5).ifNoneMatch, undefined);
    assert.equal(
      z
        .object({ threads: z.array(z.object({ revision: z.number() })) })
        .parse(JSON.parse(afterMutation)).threads[0]?.revision,
      2,
    );
  },
);

void test(
  'CLI init avoids duplicate PATCH on project creation and doctor checks project and agent in parallel',
  { timeout: 20_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'feedback-wire-cli-'));
    const config = join(directory, 'private-config');
    await mkdir(config, { mode: 0o700 });
    t.after(() => rm(directory, { recursive: true, force: true }));

    const requests: { method: string; path: string; contentType: string | undefined }[] = [];
    let project = projectSchema.parse({
      id: 'prj_fedcba9876543210',
      name: 'Wire Test Site',
      origins: ['https://example.com'],
      theme: defaultTheme,
      createdAt: new Date().toISOString(),
      createdBy: 'usr_1',
    });

    let doctorInFlight = 0;
    let doctorParallelObserved = false;
    const deferred = () => {
      let resolve: () => void = () => undefined;
      const promise = new Promise<void>((next) => {
        resolve = next;
      });
      return { promise, resolve };
    };
    const doctorBarrier = deferred();
    let doctorMode = false;

    const api = new Hono();
    api.post('/api/projects', async (c) => {
      requests.push({
        method: c.req.method,
        path: c.req.path,
        contentType: c.req.header('content-type'),
      });
      const input = z
        .object({
          name: z.string(),
          origins: z.array(z.string()),
          theme: projectSchema.shape.theme.optional(),
        })
        .parse(await c.req.json());
      project = projectSchema.parse({
        ...project,
        name: input.name,
        origins: input.origins,
        theme: input.theme ?? defaultTheme,
      });
      return c.json({ project }, 201);
    });
    api.get(`/api/projects/${project.id}`, async (c) => {
      requests.push({
        method: c.req.method,
        path: c.req.path,
        contentType: c.req.header('content-type'),
      });
      if (doctorMode) {
        doctorInFlight++;
        if (doctorInFlight >= 2) {
          doctorParallelObserved = true;
          doctorBarrier.resolve();
        } else {
          await Promise.race([
            doctorBarrier.promise,
            new Promise((timeout) => setTimeout(timeout, 1500)),
          ]);
        }
      }
      return c.json({ project });
    });
    api.patch(`/api/projects/${project.id}`, async (c) => {
      requests.push({
        method: c.req.method,
        path: c.req.path,
        contentType: c.req.header('content-type'),
      });
      const input = z.object({ theme: projectSchema.shape.theme }).parse(await c.req.json());
      project = projectSchema.parse({ ...project, theme: input.theme });
      return c.json({ project });
    });
    api.get('/api/me', async (c) => {
      requests.push({
        method: c.req.method,
        path: c.req.path,
        contentType: c.req.header('content-type'),
      });
      if (doctorMode) {
        doctorInFlight++;
        if (doctorInFlight >= 2) {
          doctorParallelObserved = true;
          doctorBarrier.resolve();
        } else {
          await Promise.race([
            doctorBarrier.promise,
            new Promise((timeout) => setTimeout(timeout, 1500)),
          ]);
        }
      }
      return c.json({ user: { id: 'usr_1', name: 'Owner' }, kind: 'agent' });
    });

    const server = serve({ fetch: api.fetch, port: 0, hostname: '127.0.0.1' });
    t.after(() => {
      server.close();
    });
    await once(server, 'listening');
    const port = z.object({ port: z.number() }).parse(server.address()).port;
    const origin = `http://127.0.0.1:${port}`;

    await writeFile(
      join(config, 'credentials.json'),
      JSON.stringify({
        [origin]: { token: 'account-token', expiresAt: Date.now() + 600_000 },
        [bindingKey(origin, project.id, directory)]: {
          token: 'fta_agent_token',
          expiresAt: Date.now() + 600_000,
        },
      }),
      { mode: 0o600 },
    );

    const cliEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: directory,
      FEEDBACK_CONFIG_DIR: config,
    };
    delete cliEnv.FEEDBACK_TOKEN;

    const runCli = (args: string[]) =>
      execFileAsync(process.execPath, ['--import', 'tsx', resolve('src/cli/main.ts'), ...args], {
        cwd: resolve('.'),
        env: cliEnv,
      });

    // Creating a new project with theme flags sends POST /api/projects once and no PATCH.
    const created = await runCli([
      'init',
      '--server',
      origin,
      '--workspace',
      directory,
      '--name',
      'Wire Test Site',
      '--origin',
      'https://example.com',
      '--accent',
      '#123456',
      '--mode',
      'dark',
      '--placement',
      'bottom-left',
      '--no-agent',
      '--json',
    ]);
    assert.equal(project.theme.accent, '#123456');
    assert.equal(project.theme.mode, 'dark');
    assert.equal(project.theme.placement, 'bottom-left');
    assert.deepEqual(
      requests.map(({ method, path }) => `${method} ${path}`),
      ['POST /api/projects'],
    );
    assert.equal(itemAt(requests, 0).contentType, 'application/json');
    assert.equal(
      z.object({ config: z.object({ projectId: z.string() }) }).parse(JSON.parse(created.stdout))
        .config.projectId,
      project.id,
    );

    // Updating an existing linked project with theme flags still issues GET + PATCH.
    requests.length = 0;
    await runCli([
      'init',
      '--server',
      origin,
      '--workspace',
      directory,
      '--project',
      project.id,
      '--accent',
      '#654321',
      '--no-agent',
      '--json',
    ]);
    assert.equal(project.theme.accent, '#654321');
    assert.deepEqual(
      requests.map(({ method, path }) => `${method} ${path}`),
      [`GET /api/projects/${project.id}`, `PATCH /api/projects/${project.id}`],
    );
    assert.equal(itemAt(requests, 0).contentType, undefined);
    assert.equal(itemAt(requests, 1).contentType, 'application/json');

    // doctor executes GET /api/projects/:id and GET /api/me concurrently.
    requests.length = 0;
    doctorMode = true;
    const doctor = await runCli(['doctor', '--workspace', directory]);
    assert.equal(doctorParallelObserved, true);
    assert.equal(z.object({ ok: z.boolean() }).parse(JSON.parse(doctor.stdout)).ok, true);
    assert.ok(requests.every((entry) => entry.contentType === undefined));
  },
);
