import type {
  Context,
  Member,
  Project,
  PublicJob,
  Role,
  Theme,
  Thread,
  User,
} from '../../shared/models.js';
import {
  array,
  email,
  emoji,
  nullable,
  number,
  oneOf,
  optional,
  origin,
  parser,
  record,
  strictRecord,
  string,
  url,
} from './validate.js';
import type { Parser } from './validate.js';

const themeModes = ['light', 'dark', 'system'] as const;
const themeRadii = ['square', 'soft', 'round'] as const;
const themeDensities = ['comfortable', 'compact'] as const;
const themePlacements = ['bottom-right', 'bottom-left'] as const;
const themeKeys = ['mode', 'accent', 'radius', 'density', 'placement'] as const;
const colorPattern = /^#[\da-fA-F]{6}$/;

export const themeModeSchema = parser<Theme['mode']>((input) => oneOf(input, themeModes));
export const themeColorSchema = parser<string>((input) =>
  string(input, { regex: colorPattern, message: 'Use a six-digit hex color.' }),
);
export const themeRadiusSchema = parser<Theme['radius']>((input) => oneOf(input, themeRadii));
export const themeDensitySchema = parser<Theme['density']>((input) => oneOf(input, themeDensities));
export const themePlacementSchema = parser<Theme['placement']>((input) =>
  oneOf(input, themePlacements),
);

export const defaultTheme: Theme = {
  mode: 'system',
  accent: '#0647ff',
  radius: 'square',
  density: 'comfortable',
  placement: 'bottom-right',
};

export const themeSchema: Parser<Theme> = parser((input) => {
  const data = strictRecord(input, themeKeys);
  return {
    mode: data.mode === undefined ? defaultTheme.mode : themeModeSchema.parse(data.mode),
    accent: data.accent === undefined ? defaultTheme.accent : themeColorSchema.parse(data.accent),
    radius: data.radius === undefined ? defaultTheme.radius : themeRadiusSchema.parse(data.radius),
    density:
      data.density === undefined ? defaultTheme.density : themeDensitySchema.parse(data.density),
    placement:
      data.placement === undefined
        ? defaultTheme.placement
        : themePlacementSchema.parse(data.placement),
  };
});

export interface ThemeOverrides {
  mode?: Theme['mode'] | undefined;
  accent?: string | undefined;
  radius?: Theme['radius'] | undefined;
  density?: Theme['density'] | undefined;
  placement?: Theme['placement'] | undefined;
}

// A key that is present with an undefined value stays present, as with Zod's optional fields.
export const themeOverridesSchema: Parser<ThemeOverrides> = parser((input) => {
  const data = strictRecord(input, themeKeys);
  return {
    ...('mode' in data ? { mode: optional(data.mode, themeModeSchema.parse) } : {}),
    ...('accent' in data ? { accent: optional(data.accent, themeColorSchema.parse) } : {}),
    ...('radius' in data ? { radius: optional(data.radius, themeRadiusSchema.parse) } : {}),
    ...('density' in data ? { density: optional(data.density, themeDensitySchema.parse) } : {}),
    ...('placement' in data
      ? { placement: optional(data.placement, themePlacementSchema.parse) }
      : {}),
  };
});

export const publicUserSchema: Parser<User> = parser((input) => {
  const data = record(input);
  return {
    id: string(data.id),
    name: string(data.name),
    email: email(data.email),
    createdAt: string(data.createdAt),
  };
});

const roles = ['owner', 'member', 'viewer'] as const;
const roleSchema: Parser<Role> = parser((input) => oneOf(input, roles));

export const memberSchema: Parser<Member> = parser((input) => {
  const data = record(input);
  return {
    id: string(data.id),
    projectId: string(data.projectId),
    userId: string(data.userId),
    role: roleSchema.parse(data.role),
  };
});

export const projectSchema: Parser<Project> = parser((input) => {
  const data = record(input);
  return {
    id: string(data.id),
    name: string(data.name),
    origins: array(data.origins, origin),
    theme: themeSchema.parse(data.theme),
    createdAt: string(data.createdAt),
    createdBy: string(data.createdBy),
    ...(data.workVersion !== undefined
      ? { workVersion: number(data.workVersion, { int: true, nonnegative: true }) }
      : {}),
  };
});

const anchorKeys = ['selector', 'feedbackId', 'tag', 'text', 'label', 'rect'] as const;
const contextKeys = ['url', 'viewport', 'deployment', 'anchor'] as const;

export const contextSchema: Parser<Context> = parser((input) => {
  const data = strictRecord(input, contextKeys);
  const viewport = record(data.viewport);
  const anchor = strictRecord(data.anchor, anchorKeys);
  const rect = record(anchor.rect);
  return {
    url: url(data.url, { max: 1500 }),
    viewport: {
      width: number(viewport.width, { int: true, min: 1, max: 20000 }),
      height: number(viewport.height, { int: true, min: 1, max: 20000 }),
    },
    deployment: nullable(data.deployment, (value) => string(value, { max: 150 })),
    anchor: {
      selector: string(anchor.selector, { max: 700 }),
      feedbackId: nullable(anchor.feedbackId, (value) => string(value, { max: 120 })),
      tag: string(anchor.tag, { max: 40 }),
      text: string(anchor.text, { max: 300 }),
      label: string(anchor.label, { max: 200 }),
      rect: {
        x: number(rect.x),
        y: number(rect.y),
        width: number(rect.width, { nonnegative: true }),
        height: number(rect.height, { nonnegative: true }),
      },
    },
  };
});

const messageKinds = ['human', 'agent'] as const;
const threadStatuses = ['open', 'resolved'] as const;

export const threadSchema: Parser<Thread> = parser((input) => {
  const data = record(input);
  return {
    id: string(data.id),
    projectId: string(data.projectId),
    context: contextSchema.parse(data.context),
    status: oneOf(data.status, threadStatuses),
    messages: array(data.messages, (item) => {
      const message = record(item);
      return {
        id: string(message.id),
        actorId: string(message.actorId),
        author: string(message.author),
        kind: oneOf(message.kind, messageKinds),
        body: string(message.body),
        createdAt: string(message.createdAt),
        reactions: array(message.reactions, (reactionItem) => {
          const reaction = record(reactionItem);
          return {
            emoji: emoji(reaction.emoji),
            actorId: string(reaction.actorId),
            name: string(reaction.name),
          };
        }),
      };
    }),
    ...(data.messageCount !== undefined
      ? { messageCount: number(data.messageCount, { int: true, nonnegative: true }) }
      : {}),
    ...(data.unsubmittedMessageCount !== undefined
      ? {
          unsubmittedMessageCount: number(data.unsubmittedMessageCount, {
            int: true,
            nonnegative: true,
          }),
        }
      : {}),
    revision: number(data.revision),
    createdAt: string(data.createdAt),
    updatedAt: string(data.updatedAt),
  };
});

const deliveryStages = [
  'planning',
  'implemented',
  'reviewed',
  'merged',
  'deployed',
  'verified',
] as const;
const deliveryKeys = [
  'stage',
  'summary',
  'remaining',
  'runUrl',
  'pullRequestUrl',
  'reviewUrl',
  'deploymentUrl',
  'verificationUrl',
  'commit',
] as const;
const commitPattern = /^[a-f0-9]{40}$/;
const threadRunPattern = /^t3-thread:\/\/v1\/[^\s]+$/;

function parseEvidenceUrl(input: unknown): string {
  return url(input, { max: 2000, httpsOnly: true, message: 'Use an HTTPS evidence link.' });
}

function parseRunUrl(input: unknown): string {
  const value = string(input, { max: 2000 });
  if (!threadRunPattern.test(value)) parseEvidenceUrl(value);
  return value;
}

const deliveryDetailsSchema = parser<NonNullable<PublicJob['delivery']>['details']>((input) => {
  const data = strictRecord(input, deliveryKeys);
  const stage = oneOf(data.stage, deliveryStages);
  const summary = string(data.summary, { trim: true, min: 1, max: 2000 });
  const remaining = array(
    data.remaining,
    (item) => string(item, { trim: true, min: 1, max: 500 }),
    { max: 50 },
  );
  const runUrl = data.runUrl !== undefined ? parseRunUrl(data.runUrl) : undefined;
  const pullRequestUrl =
    data.pullRequestUrl !== undefined ? parseEvidenceUrl(data.pullRequestUrl) : undefined;
  const reviewUrl = data.reviewUrl !== undefined ? parseEvidenceUrl(data.reviewUrl) : undefined;
  const deploymentUrl =
    data.deploymentUrl !== undefined ? parseEvidenceUrl(data.deploymentUrl) : undefined;
  const verificationUrl =
    data.verificationUrl !== undefined ? parseEvidenceUrl(data.verificationUrl) : undefined;
  const commit =
    data.commit !== undefined ? string(data.commit, { regex: commitPattern }) : undefined;

  const reviewed = ['reviewed', 'merged', 'deployed', 'verified'].includes(stage);
  const merged = ['merged', 'deployed', 'verified'].includes(stage);
  const deployed = ['deployed', 'verified'].includes(stage);
  if (
    (reviewed && (!pullRequestUrl || !reviewUrl)) ||
    (merged && !commit) ||
    (deployed && !deploymentUrl)
  ) {
    throw new Error(
      'Record the PR, review, exact commit and deployment evidence required by this delivery stage.',
    );
  }
  if (
    stage === 'verified' &&
    (remaining.length ||
      !pullRequestUrl ||
      !reviewUrl ||
      !deploymentUrl ||
      !verificationUrl ||
      !commit)
  ) {
    throw new Error(
      'Verified delivery requires no remaining work and PR, review, deployment, verification and exact-commit evidence.',
    );
  }
  return {
    stage,
    summary,
    remaining,
    ...(runUrl !== undefined ? { runUrl } : {}),
    ...(pullRequestUrl !== undefined ? { pullRequestUrl } : {}),
    ...(reviewUrl !== undefined ? { reviewUrl } : {}),
    ...(deploymentUrl !== undefined ? { deploymentUrl } : {}),
    ...(verificationUrl !== undefined ? { verificationUrl } : {}),
    ...(commit !== undefined ? { commit } : {}),
  };
});

const jobStatuses = ['queued', 'running', 'review', 'failed', 'cancelled'] as const;
const jobAttentions = ['unclaimed', 'interrupted', 'remaining', 'unverified'] as const;

export const publicJobSchema: Parser<PublicJob> = parser((input) => {
  const data = record(input);
  return {
    id: string(data.id),
    projectId: string(data.projectId),
    threadId: string(data.threadId),
    requestedBy: string(data.requestedBy),
    revision: number(data.revision),
    status: oneOf(data.status, jobStatuses),
    createdAt: string(data.createdAt),
    updatedAt: string(data.updatedAt),
    claimedBy: nullable(data.claimedBy, string),
    leaseExpiresAt: nullable(data.leaseExpiresAt, number),
    runId: nullable(data.runId, string),
    result: nullable(data.result, string),
    ...(data.delivery !== undefined
      ? {
          delivery: (() => {
            const delivery = record(data.delivery);
            return {
              details: deliveryDetailsSchema.parse(delivery.details),
              reportedAt: string(delivery.reportedAt),
            };
          })(),
        }
      : {}),
    ...(data.recovery !== undefined
      ? {
          recovery: (() => {
            const recovery = record(data.recovery);
            return {
              inspection: string(recovery.inspection),
              resumedAt: string(recovery.resumedAt),
              previousRunId: nullable(recovery.previousRunId, string),
            };
          })(),
        }
      : {}),
    ...(data.attention !== undefined ? { attention: oneOf(data.attention, jobAttentions) } : {}),
  };
});

export const userEnvelopeSchema = parser<{ user: User }>((input) => ({
  user: publicUserSchema.parse(record(input).user),
}));

export const threadEnvelopeSchema = parser<{ thread: Thread }>((input) => {
  const data = record(input);
  return { thread: threadSchema.parse(data.thread) };
});

export const jobEnvelopeSchema = parser<{ job: PublicJob; thread?: Thread | undefined }>(
  (input) => {
    const data = record(input);
    return {
      job: publicJobSchema.parse(data.job),
      ...(data.thread !== undefined ? { thread: threadSchema.parse(data.thread) } : {}),
    };
  },
);

export interface ThreadPage {
  threads: Thread[];
  jobs: PublicJob[];
  nextBefore: number | null;
}

// Thread lists omit `jobs` when the request sets jobs=0.
export const threadPageSchema = parser<ThreadPage>((input) => {
  const data = record(input);
  return {
    threads: array(data.threads, threadSchema.parse),
    jobs: data.jobs === undefined ? [] : array(data.jobs, publicJobSchema.parse),
    nextBefore: nullable(data.nextBefore, number),
  };
});

export interface ThreadDetail {
  thread: Thread;
  jobs: PublicJob[];
}

export const threadDetailSchema = parser<ThreadDetail>((input) => {
  const data = record(input);
  return {
    thread: threadSchema.parse(data.thread),
    jobs: array(data.jobs, publicJobSchema.parse),
  };
});
