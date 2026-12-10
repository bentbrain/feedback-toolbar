import data from 'emojibase-data/en/data.json' with { type: 'json' };
import messages from 'emojibase-data/en/messages.json' with { type: 'json' };
import { digest } from './security.js';
import { emojiSchema } from '../shared/models.js';

function canonicalEmoji(emoji: string) {
  // Emojibase adds redundant VS16 selectors to some emoji-presentation characters.
  return emojiSchema.safeParse(emoji).success
    ? emoji
    : emojiSchema.parse(emoji.replace(/\uFE0F/g, ''));
}
const flagSubgroups = new Set(
  messages.subgroups
    .filter((subgroup) => subgroup.key === 'country-flag' || subgroup.key === 'subdivision-flag')
    .map((subgroup) => subgroup.order),
);

const pickerData = data
  .filter((emoji) => emoji.group !== undefined)
  .map((emoji) => ({
    emoji: canonicalEmoji(emoji.emoji),
    group: emoji.group,
    version: emoji.version,
    label: emoji.label,
    ...(emoji.tags && emoji.tags.length > 0 ? { tags: emoji.tags } : {}),
    ...(emoji.subgroup !== undefined && flagSubgroups.has(emoji.subgroup)
      ? { subgroup: emoji.subgroup }
      : {}),
    ...(emoji.skins && emoji.skins.length > 0
      ? {
          skins: emoji.skins.map((skin) => ({
            emoji: canonicalEmoji(skin.emoji),
            tone: skin.tone,
          })),
        }
      : {}),
  }));

const pickerMessages = {
  groups: messages.groups.filter((group) => group.key !== 'component'),
  skinTones: messages.skinTones,
  subgroups: messages.subgroups.filter(
    (subgroup) => subgroup.key === 'country-flag' || subgroup.key === 'subdivision-flag',
  ),
};

const license =
  'MIT License\n\nCopyright (c) 2017-2019 Miles Johnson\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.\n';

export const emojiDataHeaders = {
  'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
  Link: '</api/emoji-data/v1/en/license.txt>; rel="license"',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; connect-src 'self'; frame-ancestors 'none'",
};

function asset(contents: string, type: string) {
  return { contents, type, etag: `"${digest(contents)}"` };
}

const files = new Map([
  ['data.json', asset(JSON.stringify(pickerData), 'application/json')],
  ['messages.json', asset(JSON.stringify(pickerMessages), 'application/json')],
  ['license.txt', asset(license, 'text/plain')],
]);

export function emojiDataFiles(): readonly { file: string; contents: string }[] {
  return [...files.entries()].map(([file, item]) => ({ file, contents: item.contents }));
}

function matchesIfNoneMatch(header: string | null | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(',').some((candidate) => {
    const token = candidate.trim();
    if (token === '*') return true;
    const normalized = token.startsWith('W/') ? token.slice(2) : token;
    return normalized === etag;
  });
}

export function emojiDataResponse(
  file: string,
  request?: { method?: string; headers?: Pick<Headers, 'get'> },
) {
  const item = files.get(file);
  if (!item) return Response.json({ error: 'Not found.' }, { status: 404 });
  const headers = {
    ...emojiDataHeaders,
    ETag: item.etag,
  };
  if (matchesIfNoneMatch(request?.headers?.get('if-none-match'), item.etag))
    return new Response(null, { status: 304, headers });
  const contentHeaders = {
    'Content-Type': `${item.type}; charset=utf-8`,
    ...headers,
  };
  if (request?.method === 'HEAD')
    return new Response(null, { status: 200, headers: contentHeaders });
  return new Response(item.contents, { headers: contentHeaders });
}
