type ParseResult<T> = { success: true; data: T } | { success: false; error: string };

export interface Parser<T> {
  readonly parse: (input: unknown) => T;
  readonly safeParse: (input: unknown) => ParseResult<T>;
}

export function parser<T>(fn: (input: unknown) => T): Parser<T> {
  return {
    parse: fn,
    safeParse(input: unknown): ParseResult<T> {
      try {
        return { success: true, data: fn(input) };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Invalid input.',
        };
      }
    },
  };
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

export function record(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) throw new Error('Expected an object.');
  return input;
}

export function strictRecord(
  input: unknown,
  allowedKeys: readonly string[],
): Record<string, unknown> {
  const value = record(input);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) throw new Error(`Unexpected key: ${key}`);
  }
  return value;
}

export function string(
  input: unknown,
  options?: {
    min?: number;
    max?: number;
    trim?: boolean;
    regex?: RegExp;
    message?: string;
  },
): string {
  if (typeof input !== 'string') throw new Error(options?.message ?? 'Expected a string.');
  const value = options?.trim ? input.trim() : input;
  if (options?.min !== undefined && value.length < options.min)
    throw new Error(options.message ?? 'String is too short.');
  if (options?.max !== undefined && value.length > options.max)
    throw new Error(options.message ?? 'String is too long.');
  if (options?.regex && !options.regex.test(value))
    throw new Error(options.message ?? 'Invalid string format.');
  return value;
}

export function number(
  input: unknown,
  options?: {
    int?: boolean;
    min?: number;
    max?: number;
    positive?: boolean;
    nonnegative?: boolean;
  },
): number {
  if (typeof input !== 'number' || !Number.isFinite(input)) throw new Error('Expected a number.');
  if (options?.int && !Number.isSafeInteger(input)) throw new Error('Expected an integer.');
  if (options?.nonnegative && input < 0) throw new Error('Expected a non-negative number.');
  if (options?.positive && input <= 0) throw new Error('Expected a positive number.');
  if (options?.min !== undefined && input < options.min) throw new Error('Number is too small.');
  if (options?.max !== undefined && input > options.max) throw new Error('Number is too large.');
  return input;
}

export function boolean(input: unknown): boolean {
  if (typeof input !== 'boolean') throw new Error('Expected a boolean.');
  return input;
}

export function literal<const T extends string | number | boolean>(input: unknown, expected: T): T {
  if (input !== expected) throw new Error(`Expected ${String(expected)}.`);
  return expected;
}

export function oneOf<const T extends readonly string[]>(input: unknown, values: T): T[number] {
  for (const value of values) {
    if (input === value) return value;
  }
  throw new Error('Unexpected value.');
}

export function nullable<T>(input: unknown, parse: (value: unknown) => T): T | null {
  return input === null ? null : parse(input);
}

export function optional<T>(input: unknown, parse: (value: unknown) => T): T | undefined {
  return input === undefined ? undefined : parse(input);
}

export function array<T>(
  input: unknown,
  parseItem: (value: unknown) => T,
  options?: { min?: number; max?: number },
): T[] {
  if (!Array.isArray(input)) throw new Error('Expected an array.');
  if (options?.min !== undefined && input.length < options.min)
    throw new Error('Array has too few items.');
  if (options?.max !== undefined && input.length > options.max)
    throw new Error('Array has too many items.');
  return input.map((item) => parseItem(item));
}

// The pattern Zod's z.email() applies on the server.
const emailPattern =
  /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;

export function email(input: unknown): string {
  return string(input, { regex: emailPattern, message: 'Invalid email address.' });
}

// Like Zod's z.url(), this trims the input and drops the tabs and newlines the URL parser ignores
// before applying the length limit.
export function url(
  input: unknown,
  options?: { max?: number; httpsOnly?: boolean; message?: string },
): string {
  const trimmed = string(input).trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(options?.message ?? 'Invalid URL.');
  }
  const value = string(
    trimmed.replace(/[\t\n\r]/g, ''),
    options?.max !== undefined ? { max: options.max } : undefined,
  );
  if (options?.httpsOnly && parsed.protocol !== 'https:')
    throw new Error(options.message ?? 'Use an HTTPS URL.');
  return value;
}

export function origin(input: unknown): string {
  const value = string(input, { max: 300 });
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Use an exact http(s) origin.');
  }
  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.origin === 'null' ||
    value !== parsed.origin
  ) {
    throw new Error('Use an exact http(s) origin without a path, credentials, or wildcard.');
  }
  if (
    parsed.protocol === 'http:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  ) {
    throw new Error('Public origins must use HTTPS.');
  }
  return value;
}

// Covers keycap sequences, regional indicator pairs, subdivision tag sequences,
// Extended_Pictographic (with optional VS16, skin tone modifier, and ZWJ chains),
// and standalone skin tone modifiers — matching every Emojibase 17 entry.
const singleEmojiPattern =
  /^(?:(?:\p{Regional_Indicator}{2})|(?:[#*0-9]\uFE0F?\u20E3)|(?:\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F})|(?:\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D(?:\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?))*)|\p{Emoji_Modifier})(?![\s\S])/u;

export function emoji(input: unknown): string {
  return string(input, {
    min: 1,
    max: 64,
    regex: singleEmojiPattern,
    message: 'Use a single emoji.',
  });
}
