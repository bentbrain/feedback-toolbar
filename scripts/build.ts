import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { compile, optimize } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function findGeistMonoAsset(dashboardAssets: readonly string[]): string {
  const matches = dashboardAssets.filter((file) =>
    /^geist-mono-latin-400-normal-[A-Za-z0-9_-]+\.woff2$/.test(file),
  );
  if (matches.length !== 1 || !matches[0]) {
    throw new Error(
      `Expected exactly one Geist Mono woff2 asset in dashboard-assets, found ${matches.length}.`,
    );
  }
  return matches[0];
}

export async function buildToolbarStyles(fontAsset: string): Promise<string> {
  const compiler = await compile(await readFile('src/browser/styles.css', 'utf8'), {
    base: resolve('src/browser'),
    onDependency: () => {
      /* This is a one-shot build; the compiler resolves and bundles every stylesheet. */
    },
  });
  const scanner = new Scanner({ sources: compiler.sources });
  const fontLicense = await readFile(
    new URL(import.meta.resolve('@fontsource/geist-mono/LICENSE')),
    'utf8',
  );
  const fontFace = `@font-face{font-family:'Geist Mono';font-style:normal;font-weight:400;font-display:swap;src:url(./dashboard-assets/${fontAsset}) format('woff2');}`;
  return `/*! ${fontLicense} */\n${optimize(`${fontFace}${compiler.build(scanner.scan())}`, { minify: true }).code}`;
}

async function main() {
  await mkdir('dist', { recursive: true });
  const sonnerCss = {
    name: 'external-sonner-styles',
    setup(build: import('esbuild').PluginBuild) {
      build.onLoad({ filter: /sonner\/dist\/index\.mjs$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8');
        const injections = source.match(/^__insertCSS\(.*\);$/gm);
        if (injections?.length !== 1)
          throw new Error(
            'Sonner CSS packaging changed. Review the CSP-safe external stylesheet integration.',
          );
        return { contents: source.replace(/^__insertCSS\(.*\);$/gm, ''), loader: 'js' };
      });
    },
  };
  await Promise.all([
    build({
      entryPoints: ['src/browser/toolbar-boot.ts'],
      bundle: true,
      outfile: 'dist/toolbar.js',
      platform: 'browser',
      format: 'esm',
      target: 'es2022',
      sourcemap: true,
      minify: true,
    }),
    build({
      entryPoints: ['src/browser/embed.ts'],
      bundle: true,
      outfile: 'dist/embed.js',
      platform: 'browser',
      format: 'iife',
      target: 'es2022',
      minify: true,
    }),
    build({
      entryPoints: ['src/browser/embed-module.ts'],
      bundle: true,
      outfile: 'dist/embed-module.js',
      platform: 'browser',
      format: 'esm',
      target: 'es2022',
      minify: true,
    }),
    build({
      entryPoints: ['src/server/main.ts', 'src/cli/main.ts', 'src/cli/mcp.ts'],
      bundle: true,
      outdir: 'dist',
      outbase: 'src',
      platform: 'node',
      format: 'esm',
      target: 'node24',
      packages: 'external',
      sourcemap: true,
    }),
    promisify(execFile)(process.execPath, ['node_modules/@react-router/dev/bin.cjs', 'build'], {
      env: process.env,
      timeout: 120_000,
    }).then(({ stdout, stderr }) => {
      process.stdout.write(stdout);
      process.stderr.write(stderr);
    }),
  ]);
  await build({
    entryPoints: ['src/browser/toolbar.tsx'],
    bundle: true,
    outfile: 'dist/dashboard/client/dashboard-assets/toolbar-ui.js',
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    minify: true,
    plugins: [sonnerCss],
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const dashboardAssets = await readdir('dist/dashboard/client/dashboard-assets');
  const fontAsset = findGeistMonoAsset(dashboardAssets);
  await writeFile('dist/styles.css', await buildToolbarStyles(fontAsset));
  await writeFile('dist/server.js', "import './server/main.js';\n");
  await writeFile('dist/cli.js', "#!/usr/bin/env node\nimport './cli/main.js';\n", { mode: 0o755 });
  await writeFile(
    'dist/embed.d.ts',
    `export interface FeedbackOptions { server: string; projectId: string; theme?: { mode?: 'light' | 'dark' | 'system'; accent?: string; radius?: 'square' | 'soft' | 'round'; density?: 'comfortable' | 'compact'; placement?: 'bottom-right' | 'bottom-left' }; deployment?: string; }\nexport declare function mountFeedback(options: FeedbackOptions): { destroy(): void };\n`,
  );
  await writeFile(
    'dist/browser-assets.json',
    JSON.stringify(
      [
        'toolbar.js',
        'embed.js',
        'embed-module.js',
        'styles.css',
        ...dashboardAssets.map((file) => `dashboard-assets/${file}`),
      ],
      null,
      2,
    ),
  );
  await Promise.all(['dist/app.js', 'dist/app.js.map'].map((file) => rm(file, { force: true })));
  console.log('Built dashboard, service, CLI, MCP server, and browser embeds.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
