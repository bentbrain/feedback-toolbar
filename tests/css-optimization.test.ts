import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { build } from 'esbuild';
import { buildToolbarStyles, findGeistMonoAsset } from '../scripts/build.js';

const dashboardAssetsDir = 'dist/dashboard/client/dashboard-assets';

void test('findGeistMonoAsset selects the single hashed Geist Mono woff2 file', () => {
  assert.equal(
    findGeistMonoAsset([
      'dashboard-abc123.css',
      'geist-mono-latin-400-normal-DTRLJnHl.woff2',
      'entry.client-xyz.js',
    ]),
    'geist-mono-latin-400-normal-DTRLJnHl.woff2',
  );
  assert.throws(() => findGeistMonoAsset(['dashboard-abc123.css']), /Expected exactly one/);
  assert.throws(
    () =>
      findGeistMonoAsset([
        'geist-mono-latin-400-normal-AAA.woff2',
        'geist-mono-latin-400-normal-BBB.woff2',
      ]),
    /Expected exactly one/,
  );
});

void test('toolbar and dashboard stylesheets disable repo-wide Tailwind scanning and scope their sources', async () => {
  const toolbarCompiler = await compile(await readFile('src/browser/styles.css', 'utf8'), {
    base: resolve('src/browser'),
    onDependency: () => {
      /* One-shot check. */
    },
  });
  assert.equal(toolbarCompiler.root, 'none');
  const toolbarFiles = new Scanner({ sources: toolbarCompiler.sources }).files;
  assert.ok(toolbarFiles.length > 0);
  const toolbarBundle = await build({
    entryPoints: ['src/browser/toolbar.tsx'],
    bundle: true,
    write: false,
    metafile: true,
    platform: 'browser',
    format: 'esm',
    logLevel: 'silent',
  });
  const toolbarComponents = Object.keys(toolbarBundle.metafile.inputs).filter((input) =>
    input.startsWith('src/browser/components/'),
  );
  assert.ok(toolbarComponents.length > 0);
  for (const component of toolbarComponents)
    assert.ok(
      toolbarFiles.includes(resolve(component)),
      `Toolbar CSS should scan ${component}, which the toolbar imports`,
    );
  for (const excluded of [
    '/dashboard/',
    '/brand.tsx',
    '/choice.tsx',
    '/dashboard-ui.tsx',
    '/sidebar.tsx',
    '/dialog.tsx',
    '/sheet.tsx',
    '/tabs.tsx',
    '/select.tsx',
    '/dropdown-menu.tsx',
    '/card.tsx',
    '/field.tsx',
    '/breadcrumb.tsx',
  ]) {
    assert.equal(
      toolbarFiles.some((file) => file.includes(excluded)),
      false,
      `Toolbar CSS should not scan ${excluded}`,
    );
  }

  const dashboardCompiler = await compile(
    await readFile('src/browser/dashboard/dashboard.css', 'utf8'),
    {
      base: resolve('src/browser/dashboard'),
      onDependency: () => {
        /* One-shot check. */
      },
    },
  );
  assert.equal(dashboardCompiler.root, 'none');
  const dashboardFiles = new Scanner({ sources: dashboardCompiler.sources }).files;
  assert.ok(dashboardFiles.length > 0);
  for (const excluded of [
    '/toolbar.tsx',
    '/embed.ts',
    '/embed-module.ts',
    '/loader.ts',
    '/host-',
  ]) {
    assert.equal(
      dashboardFiles.some((file) => file.includes(excluded)),
      false,
      `Dashboard CSS should not scan ${excluded}`,
    );
  }
});

void test('toolbar stylesheet references external Geist Mono woff2, drops dashboard rules, and stays within budget', async () => {
  const assets = await readdir(dashboardAssetsDir);
  const fontAsset = findGeistMonoAsset(assets);
  const css = await buildToolbarStyles(fontAsset);

  assert.equal(css.includes('data:font/woff2'), false);
  assert.ok(css.includes(`./dashboard-assets/${fontAsset}`));
  assert.ok(css.includes('SIL OPEN FONT LICENSE Version 1.1'));

  for (const forbidden of [
    '.preview-dots',
    'sidebar-menu-button',
    'sidebar-content',
    'sidebar-header',
    'sidebar-footer',
    'select-trigger',
    'dropdown-menu-item',
  ]) {
    assert.equal(
      css.includes(forbidden),
      false,
      `Toolbar stylesheet should not contain dashboard-only selector ${forbidden}`,
    );
  }

  for (const required of [
    '.toolbar-document',
    '.eyebrow',
    '[data-sonner-toast]',
    '[data-touch-target]',
    '.dark',
    '--primary',
  ]) {
    assert.ok(css.includes(required), `Toolbar stylesheet missing required rule ${required}`);
  }

  const rawBytes = Buffer.byteLength(css, 'utf8');
  const gzipBytes = gzipSync(Buffer.from(css, 'utf8'), { level: 9 }).length;
  assert.ok(rawBytes < 65_000, `Expected toolbar CSS raw size < 65 KB, got ${rawBytes} B`);
  assert.ok(gzipBytes < 15_000, `Expected toolbar CSS gzip size < 15 KB, got ${gzipBytes} B`);
});

void test('dashboard stylesheet includes dashboard rules, excludes toolbar-document, and stays within budget', async () => {
  const assets = await readdir(dashboardAssetsDir);
  const fontAsset = findGeistMonoAsset(assets);
  const dashboardCssFiles = assets.filter(
    (file) => file.startsWith('dashboard-') && file.endsWith('.css'),
  );
  assert.equal(dashboardCssFiles.length, 1);
  const cssFile = dashboardCssFiles[0];
  assert.ok(cssFile);
  const css = await readFile(`${dashboardAssetsDir}/${cssFile}`, 'utf8');

  assert.equal(css.includes('toolbar-document'), false);
  assert.ok(css.includes(fontAsset));
  assert.ok(css.includes('SIL OPEN FONT LICENSE Version 1.1'));
  for (const required of ['.preview-dots', 'sidebar-content', '.eyebrow', '[data-sonner-toast]']) {
    assert.ok(css.includes(required), `Dashboard stylesheet missing required rule ${required}`);
  }

  const rawBytes = Buffer.byteLength(css, 'utf8');
  const gzipBytes = gzipSync(Buffer.from(css, 'utf8'), { level: 9 }).length;
  assert.ok(rawBytes < 89_000, `Expected dashboard CSS raw size < 89 KB, got ${rawBytes} B`);
  assert.ok(gzipBytes < 17_500, `Expected dashboard CSS gzip size < 17.5 KB, got ${gzipBytes} B`);
});
