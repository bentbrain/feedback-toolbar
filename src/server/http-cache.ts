const textEncoder = new TextEncoder();

// Fast non-cryptographic 64-bit dual-lane FNV-1a checksum for HTTP ETag validators.
export function computeEtag(value: string | Uint8Array): string {
  const bytes = typeof value === 'string' ? textEncoder.encode(value) : value;
  let low = 0x811c9dc5;
  let high = 0x050c5d1f;
  for (const byte of bytes) {
    low = Math.imul(low ^ byte, 0x01000193);
    high = Math.imul(high ^ byte, 0x01000193) ^ (low >>> 13);
  }
  const hex = `${(high >>> 0).toString(16).padStart(8, '0')}${(low >>> 0).toString(16).padStart(8, '0')}`;
  return `"${hex}"`;
}

function normalizeEtag(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith('W/') || trimmed.startsWith('w/') ? trimmed.slice(2) : trimmed;
}

export function matchesIfNoneMatch(header: string | null | undefined, etag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (trimmed === '*') return true;
  const target = normalizeEtag(etag);
  const tokens = trimmed.match(/(?:[Ww]\/)?"[^"]*"/g);
  if (!tokens) return false;
  return tokens.some((token) => normalizeEtag(token) === target);
}

function compactCss(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{};,])\s*/g, '$1')
    .replace(/:\s+/g, ':')
    .replace(/;}/g, '}')
    .trim();
}

function compactScript(script: string): string {
  return script
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

export function compactDemoHtml(source: string): string {
  const preserved: string[] = [];
  const placeholder = (content: string) => {
    const index = preserved.length;
    preserved.push(content);
    return `__COMPACT_BLOCK_${index}__`;
  };
  let html = source
    .replace(/<style>([\s\S]*?)<\/style>/gi, (_match, css: string) =>
      placeholder(`<style>${compactCss(css)}</style>`),
    )
    .replace(/<script>([\s\S]*?)<\/script>/gi, (_match, script: string) =>
      placeholder(`<script>${compactScript(script)}</script>`),
    );
  html = html
    .replace(/\s+/g, ' ')
    .replace(/\s+\/>/g, '/>')
    .replace(/\s+>/g, '>')
    .replace(/>\s+</g, '><')
    .trim();
  return html.replace(/__COMPACT_BLOCK_(\d+)__/g, (_match, index: string) => {
    return preserved[Number(index)] ?? '';
  });
}

export interface CachedHtmlEntry {
  body: string;
  etag: string;
}

export function demoResponse(
  request: Request,
  compactedTemplate: string,
  feedbackUrl: string,
  cache?: Map<string, CachedHtmlEntry>,
): Response {
  let entry = cache?.get(feedbackUrl);
  if (!entry) {
    const body = compactedTemplate.replaceAll('__FEEDBACK_URL__', feedbackUrl);
    entry = { body, etag: computeEtag(body) };
    cache?.set(feedbackUrl, entry);
  }
  const headers: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'public, max-age=300',
    ETag: entry.etag,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  };
  if (matchesIfNoneMatch(request.headers.get('if-none-match'), entry.etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(entry.body, { headers });
}
