import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import { originSchema, projectSchema, themeSchema } from '../shared/models.js';
import { installation } from '../shared/installation.js';
import { bindingKey, client, publicConfig, saveCredential, storedCredentials } from './client.js';
import { installHtml } from './install.js';
import { replaceFile } from '../shared/files.js';
import { deviceConnectionSchema, exchangeConnection } from '../shared/oauth.js';

const parsed = parseArgs({
  allowPositionals: true,
  options: {
    server: { type: 'string' },
    project: { type: 'string' },
    name: { type: 'string' },
    origin: { type: 'string', multiple: true },
    file: { type: 'string' },
    workspace: { type: 'string' },
    json: { type: 'boolean' },
    help: { type: 'boolean' },
    accent: { type: 'string' },
    mode: { type: 'string' },
    placement: { type: 'string' },
    'no-open': { type: 'boolean' },
    'no-agent': { type: 'boolean' },
    agent: { type: 'boolean' },
  },
});
const options = parsed.values;
const command = parsed.positionals[0] ?? 'help';
const output = (value: unknown) => {
  console.log(JSON.stringify(value, null, 2));
};
async function login() {
  const server = originSchema.parse(options.server ?? 'http://localhost:4310');
  const response = await fetch(`${server}/api/connections/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'personal', projectId: null, parentOrigin: null }),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Could not start login (${response.status}).`);
  const grant = deviceConnectionSchema.parse(await response.json());
  const destination = new URL(grant.verification_uri_complete);
  if (destination.origin !== server || destination.pathname !== '/auth')
    throw new Error('Invalid approval URL.');
  const loginUrl = destination.href;
  console.error(
    `Approve this local connection in your browser:\n${loginUrl}\nConfirm approval code: ${grant.user_code}`,
  );
  if (!options['no-open']) {
    const executable =
      process.platform === 'darwin'
        ? 'open'
        : process.platform === 'win32'
          ? 'rundll32'
          : 'xdg-open';
    const args =
      process.platform === 'win32' ? ['url.dll,FileProtocolHandler', loginUrl] : [loginUrl];
    spawn(executable, args, { stdio: 'ignore' }).on('error', () => {
      console.error('Open the authorization URL above manually.');
    });
  }
  const deadline = Date.now() + grant.expires_in * 1000;
  let interval = grant.interval;
  while (Date.now() < deadline) {
    await setTimeout(interval * 1000);
    const result = await exchangeConnection(server, grant.clientId, {
      deviceCode: grant.device_code,
    });
    if (result.pending) {
      if (result.slowDown) interval += 5;
      continue;
    }
    if (!result.connection) throw new Error('Authorization failed.');
    await saveCredential(server, result.connection);
    output({ ok: true, server, expiresAt: result.connection.expiresAt });
    return;
  }
  throw new Error('Login expired. Run login again.');
}
async function init() {
  const workspace = resolve(options.workspace ?? process.cwd());
  const existing = await publicConfig(workspace);
  const connection = await client({ server: options.server, workspace });
  const requested =
    options.project ?? (existing?.server === connection.server ? existing.projectId : undefined);
  let project;
  if (requested) {
    project = z
      .object({ project: projectSchema })
      .parse(await connection.api(`/api/projects/${requested}`)).project;
    if (options.accent || options.mode || options.placement)
      project = z.object({ project: projectSchema }).parse(
        await connection.api(`/api/projects/${project.id}`, {
          method: 'PATCH',
          body: {
            theme: themeSchema.parse({
              ...project.theme,
              ...(options.accent ? { accent: options.accent } : {}),
              ...(options.mode ? { mode: options.mode } : {}),
              ...(options.placement ? { placement: options.placement } : {}),
            }),
          },
        }),
      ).project;
  } else {
    if (!options.name || !options.origin?.length)
      throw new Error(
        'To create a project, pass --name and at least one --origin. To link one, pass --project.',
      );
    const theme = themeSchema.parse({
      ...(options.accent ? { accent: options.accent } : {}),
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.placement ? { placement: options.placement } : {}),
    });
    const key = createHash('sha256')
      .update(JSON.stringify({ workspace, name: options.name, origins: options.origin }))
      .digest('hex');
    project = z.object({ project: projectSchema }).parse(
      await connection.api('/api/projects', {
        method: 'POST',
        body: { name: options.name, origins: options.origin, theme },
        key,
      }),
    ).project;
    if (
      (options.accent && project.theme.accent !== theme.accent) ||
      (options.mode && project.theme.mode !== theme.mode) ||
      (options.placement && project.theme.placement !== theme.placement)
    )
      project = z.object({ project: projectSchema }).parse(
        await connection.api(`/api/projects/${project.id}`, {
          method: 'PATCH',
          body: {
            theme: themeSchema.parse({
              ...project.theme,
              ...(options.accent ? { accent: options.accent } : {}),
              ...(options.mode ? { mode: options.mode } : {}),
              ...(options.placement ? { placement: options.placement } : {}),
            }),
          },
        }),
      ).project;
  }
  const info = installation(project, connection.server);
  const installed = options.file
    ? await installHtml(resolve(workspace, options.file), info.snippet)
    : null;
  await replaceFile(
    join(workspace, '.feedback-toolbar.json'),
    JSON.stringify(info.config, null, 2) + '\n',
    0o644,
  );
  const key = bindingKey(connection.server, project.id, workspace);
  if (!options['no-agent']) {
    const saved = (await storedCredentials())[key];
    let connected = false;
    if (saved && saved.expiresAt > Date.now()) {
      try {
        const agent = await client({
          server: connection.server,
          projectId: project.id,
          workspace,
          agent: true,
        });
        await agent.api('/api/me');
        connected = true;
      } catch {
        connected = false;
      }
    }
    if (!connected) {
      const credential = z.object({ token: z.string(), expiresAt: z.number() }).parse(
        await connection.api(`/api/projects/${project.id}/credentials`, {
          method: 'POST',
          body: {
            name: `Local connector · ${workspace.split('/').at(-1) ?? 'workspace'}`.slice(0, 80),
          },
        }),
      );
      await saveCredential(key, credential);
    }
  }
  output({
    ...info,
    installed,
    workspace,
    agentConnected: !options['no-agent'],
    next: installed
      ? 'Open your website and sign into the toolbar.'
      : 'Install the returned snippet or module in your shared layout. For HTML files, rerun init with --file.',
  });
}
async function run() {
  if (options.help || command === 'help') {
    console.log(
      `feedback-toolbar\n\n  login --server URL                       Authorize local CLI / MCP access\n  init --name NAME --origin URL --json      Create a project and link this workspace\n  init --project ID --file index.html       Install into an existing HTML project\n  theme --accent '#72865d' --mode dark       Update the linked toolbar's theme\n  doctor                                   Check service, project, and local binding\n  threads                                  Read project feedback as JSON\n  claim                                    Claim one explicitly requested task\n  mcp [--agent]                            Serve MCP tools over stdio\n\nOptions: --server, --project, --workspace, --json, --no-agent, --no-open\nSecrets stay in your user configuration directory. Project config contains public values only.`,
    );
    return;
  }
  if (command === 'login') return login();
  if (command === 'init') return init();
  if (command === 'mcp') {
    const { startMcp } = await import('./mcp.js');
    return startMcp({
      server: options.server,
      projectId: options.project,
      workspace: options.workspace,
      agent: options.agent,
    });
  }
  const connection = await client({
    server: options.server,
    projectId: options.project,
    workspace: options.workspace,
    agent: command === 'claim' || options.agent,
  });
  if (!connection.projectId) throw new Error('Link a project with init, or pass --project.');
  if (command === 'doctor') {
    const projectId = connection.projectId;
    const checkAgent = async () => {
      const agent = options.agent
        ? connection
        : await client({
            server: connection.server,
            projectId,
            workspace: connection.workspace,
            agent: true,
          });
      await agent.api('/api/me');
    };
    const [projectResult, agentResult] = await Promise.allSettled([
      connection.api(`/api/projects/${projectId}`),
      checkAgent(),
    ]);
    if (projectResult.status === 'rejected') throw projectResult.reason;
    if (agentResult.status === 'rejected') throw agentResult.reason;
    const project = z.object({ project: projectSchema }).parse(projectResult.value).project;
    output({
      ok: true,
      server: connection.server,
      projectId: project.id,
      origins: project.origins,
      workspace: connection.workspace,
      agentConnected: true,
    });
    return;
  }
  if (command === 'threads') {
    output(await connection.api(`/api/projects/${connection.projectId}/threads`));
    return;
  }
  if (command === 'claim') {
    output(
      await connection.api(`/api/projects/${connection.projectId}/work/claim`, {
        method: 'POST',
        body: {},
      }),
    );
    return;
  }
  if (command === 'theme') {
    const p = z
      .object({ project: projectSchema })
      .parse(await connection.api(`/api/projects/${connection.projectId}`)).project;
    const theme = themeSchema.parse({
      ...p.theme,
      ...(options.accent ? { accent: options.accent } : {}),
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.placement ? { placement: options.placement } : {}),
    });
    output(await connection.api(`/api/projects/${p.id}`, { method: 'PATCH', body: { theme } }));
    return;
  }
  throw new Error(`Unknown command: ${command}. Use --help.`);
}
void run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Command failed.');
  process.exitCode = 1;
});
