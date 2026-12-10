import { brotliCompress, constants, gzip } from 'node:zlib';
import { promisify } from 'node:util';

type Encoding = 'br' | 'gzip';

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const MIN_COMPRESS_BYTES = 256;
const MAX_CACHE_ENTRIES = 128;

function negotiateEncoding(header: string | null): Encoding | null {
  if (!header) return null;
  let brQ = -1;
  let gzipQ = -1;
  let wildcardQ = -1;
  for (const rawPart of header.split(',')) {
    const [rawCoding, ...params] = rawPart.trim().toLowerCase().split(';');
    const coding = rawCoding?.trim();
    if (!coding) continue;
    let q = 1;
    for (const param of params) {
      const [key, value] = param.trim().split('=');
      if (key?.trim() === 'q' && value !== undefined) {
        const parsed = Number(value.trim());
        q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
      }
    }
    if (coding === 'br') brQ = q;
    else if (coding === 'gzip' || coding === 'x-gzip') gzipQ = q;
    else if (coding === '*') wildcardQ = q;
  }
  const effectiveBr = brQ >= 0 ? brQ : wildcardQ > 0 ? wildcardQ : 0;
  const effectiveGzip = gzipQ >= 0 ? gzipQ : wildcardQ > 0 ? wildcardQ : 0;
  if (effectiveBr <= 0 && effectiveGzip <= 0) return null;
  return effectiveBr >= effectiveGzip ? 'br' : 'gzip';
}

function isCompressibleContentType(header: string | null): boolean {
  if (!header) return false;
  const type = header.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return (
    type.startsWith('text/') ||
    type === 'application/javascript' ||
    type === 'application/json' ||
    type === 'application/xml' ||
    type === 'image/svg+xml' ||
    type.endsWith('+json') ||
    type.endsWith('+xml')
  );
}

function mergeVary(headers: Headers, value: string): void {
  const existing = headers.get('vary');
  if (!existing) {
    headers.set('Vary', value);
    return;
  }
  if (existing.trim() === '*') return;
  const parts = existing
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.some((part) => part.toLowerCase() === value.toLowerCase())) return;
  parts.push(value);
  headers.set('Vary', parts.join(', '));
}

async function compressBuffer(
  raw: Uint8Array,
  encoding: Encoding,
  cacheable: boolean,
): Promise<Uint8Array<ArrayBuffer>> {
  if (encoding === 'br') {
    const buffer = await brotliAsync(raw, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: cacheable ? 6 : 4,
        [constants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
      },
    });
    return new Uint8Array(buffer);
  }
  const buffer = await gzipAsync(raw, { level: 6 });
  return new Uint8Array(buffer);
}

function weakenEtag(headers: Headers): void {
  const etag = headers.get('etag');
  if (etag && !etag.startsWith('W/') && !etag.startsWith('w/')) {
    headers.set('ETag', `W/${etag}`);
  }
}

async function compressResponse(
  request: Request,
  response: Response,
  cache?: Map<string, Uint8Array<ArrayBuffer>>,
): Promise<Response> {
  if (
    response.status < 200 ||
    response.status === 204 ||
    response.headers.has('content-encoding') ||
    !isCompressibleContentType(response.headers.get('content-type'))
  ) {
    return response;
  }
  const headers = new Headers(response.headers);
  mergeVary(headers, 'Accept-Encoding');
  const encoding = negotiateEncoding(request.headers.get('accept-encoding'));
  const rawEtag = headers.get('etag');
  if (encoding) {
    // Deterministically use a weak validator whenever compression is negotiated so
    // GET 200, HEAD 200, and conditional 304 always emit identical ETag and Vary headers
    // regardless of compression cache state.
    weakenEtag(headers);
  }
  if (response.status === 304 || request.method === 'HEAD') {
    return new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  if (!encoding) {
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  const raw = new Uint8Array(await response.arrayBuffer());
  if (raw.byteLength < MIN_COMPRESS_BYTES) {
    return new Response(raw, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  const cacheControl = headers.get('cache-control') ?? '';
  const cacheable = Boolean(rawEtag && /\bpublic\b/i.test(cacheControl));
  const cacheKey = cacheable && rawEtag ? `${encoding}:${rawEtag}` : null;
  let compressed = cacheKey ? cache?.get(cacheKey) : undefined;
  if (!compressed) {
    compressed = await compressBuffer(raw, encoding, cacheable);
    if (cacheKey && cache) {
      if (cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(cacheKey, compressed);
    }
  }
  if (compressed.byteLength >= raw.byteLength) {
    return new Response(raw, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  headers.set('Content-Encoding', encoding);
  headers.set('Content-Length', String(compressed.byteLength));
  return new Response(compressed, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function withCompression<Env>(
  handler: (request: Request, env: Env) => Response | Promise<Response>,
): (request: Request, env: Env) => Promise<Response> {
  const cache = new Map<string, Uint8Array<ArrayBuffer>>();
  return async (request, env) => {
    const response = await handler(request, env);
    return compressResponse(request, response, cache);
  };
}
