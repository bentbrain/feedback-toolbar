import { useRef, useState } from 'react';
import { Bot, Check, Loader2, Send, Target } from 'lucide-react';
import { toast } from 'sonner';
import type { Thread } from '../../shared/models.js';
import { cn } from '../lib/utils.js';
import { relativeTime } from '../ui.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { Label } from './ui/label.js';
import { Textarea } from './ui/textarea.js';
import { MessageReactions } from './message-reactions.js';
import { Person } from './person.js';
import { JobBadge, UnsubmittedFeedback } from './work-badges.js';
import type { Work } from './work-badges.js';

function DeliveryDetails({ job }: { job: Work }) {
  const delivery = job.delivery?.details;
  if (!delivery)
    return job.status === 'review' ? (
      <p className="text-[11px] text-muted-foreground">
        Production delivery has not been recorded.
      </p>
    ) : null;
  const links = [
    { label: 'Run', url: delivery.runUrl },
    { label: 'Pull request', url: delivery.pullRequestUrl },
    { label: 'Review', url: delivery.reviewUrl },
    { label: 'Deployment', url: delivery.deploymentUrl },
    { label: 'Verification', url: delivery.verificationUrl },
  ];
  return (
    <section
      aria-label="Delivery"
      className="space-y-2 rounded-none border p-3 text-[11px] leading-5"
    >
      <p>
        {delivery.stage === 'verified' ? 'Verified in production' : `Delivery: ${delivery.stage}`}
      </p>
      <p data-feedback-content>{delivery.summary}</p>
      {delivery.remaining.length ? (
        <div role="status">
          <p>{job.status === 'cancelled' ? 'Cancelled requirements' : 'Remaining work'}</p>
          <ul className="list-disc space-y-1 pl-4">
            {delivery.remaining.map((item, index) => (
              <li data-feedback-content key={index}>
                {item}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {links.map((link) =>
          link.url ? (
            <a
              key={link.label}
              className="text-primary underline underline-offset-2"
              href={link.url}
              target="_blank"
              rel="noreferrer"
            >
              {link.label}
            </a>
          ) : null,
        )}
      </div>
      {delivery.commit ? <p className="break-all font-mono">Commit {delivery.commit}</p> : null}
      {job.recovery ? (
        <p data-feedback-content>Resumed after inspection: {job.recovery.inspection}</p>
      ) : null}
    </section>
  );
}

export function Conversation({
  thread,
  job,
  role,
  onReply,
  onReact,
  onSend,
  onResolve,
  onHighlight,
  onCancel,
  compact = false,
  actorId,
}: {
  actorId?: string | undefined;
  thread: Thread;
  job?: Work | undefined;
  role: string;
  onReply: (body: string) => Promise<void>;
  onReact: (messageId: string, emoji: string) => Promise<void>;
  onSend: () => Promise<void>;
  onResolve: () => Promise<void>;
  onHighlight?: (() => void) | undefined;
  onCancel?: (() => Promise<void>) | undefined;
  compact?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState('');
  const locked = useRef(false);
  const actionError = useRef<string | number | null>(null);
  const busy = Boolean(pending);
  const unsubmitted = Boolean(thread.unsubmittedMessageCount);
  const activeWork = !!job && ['queued', 'running'].includes(job.status);
  const work = async (label: string, action: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    if (actionError.current !== null) toast.dismiss(actionError.current);
    actionError.current = null;
    setPending(label);
    try {
      await action();
    } catch (error) {
      actionError.current = toast.error(
        error instanceof Error ? error.message : 'Could not complete this action.',
      );
    } finally {
      locked.current = false;
      setPending('');
    }
  };
  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain',
        compact && 'text-xs',
      )}
    >
      <div className="min-h-24 flex-1 overflow-y-auto px-5 py-4">
        <div className="mb-5 rounded-lg border bg-muted/40 p-3">
          <code className="block break-all text-[10px] text-primary">
            {thread.context.anchor.selector}
          </code>
          <p
            data-feedback-content
            className="mt-2 line-clamp-2 text-[11px] leading-5 text-muted-foreground"
          >
            {thread.context.anchor.text || thread.context.anchor.tag}
          </p>
          {onHighlight ? (
            <Button
              variant="ghost"
              size="xs"
              className="mt-2 text-muted-foreground"
              onClick={onHighlight}
            >
              <Target className="size-3" /> Show element
            </Button>
          ) : (
            <p className="mt-2 break-all text-[10px] text-muted-foreground">
              {thread.context.url} · {thread.context.viewport.width} ×{' '}
              {thread.context.viewport.height}
            </p>
          )}
        </div>
        {thread.messages.map((message) => (
          <div key={message.id} className="mb-5 flex gap-2.5">
            <Person name={message.author} agent={message.kind === 'agent'} small />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <strong
                  data-feedback-content
                  className="min-w-0 max-w-full break-words font-medium"
                >
                  {message.author}
                </strong>
                {message.kind === 'agent' ? (
                  <Badge variant="secondary" className="text-[9px]">
                    Agent
                  </Badge>
                ) : null}
                <time className="text-[10px] text-muted-foreground">
                  {relativeTime(message.createdAt)}
                </time>
              </div>
              <p
                data-feedback-content
                className="mt-2 whitespace-pre-wrap break-words text-xs leading-6"
              >
                {message.body}
              </p>
              <MessageReactions
                message={message}
                actorId={actorId}
                disabled={busy || role === 'viewer'}
                onReact={(emoji) => work('react', () => onReact(message.id, emoji))}
              />
            </div>
          </div>
        ))}
        {job ? (
          <div className="space-y-2">
            <JobBadge job={job} />
            <DeliveryDetails job={job} />
            {job.status === 'review' &&
            job.result &&
            !thread.messages.some(
              (message) => message.id === job.id && message.body === job.result,
            ) ? (
              <p data-feedback-content className="whitespace-pre-wrap text-xs leading-6">
                {job.result}
              </p>
            ) : null}
            <p className="text-[11px] leading-5 text-muted-foreground">
              {job.delivery?.details.stage === 'verified'
                ? 'Production verification is recorded for this request.'
                : job.status === 'queued'
                  ? job.attention === 'unclaimed'
                    ? 'This request has waited more than 10 minutes. No runner has claimed it.'
                    : 'Queued. Waiting for the agent.'
                  : job.status === 'running'
                    ? (job.leaseExpiresAt ?? 0) < Date.now()
                      ? 'The runner lost connection. Check its local run record before cancelling or requesting a retry.'
                      : 'Agent running.'
                    : job.status === 'review'
                      ? unsubmitted
                        ? 'The submitted request is ready for review. Newer feedback has not been sent.'
                        : 'Review the proposed change before resolving this thread.'
                      : job.status === 'failed' && job.result
                        ? job.result
                        : `Work ${job.status}.`}
            </p>
          </div>
        ) : null}
      </div>
      {unsubmitted ? (
        <div role="status" className="shrink-0 space-y-2 border-t bg-card px-5 py-3">
          <UnsubmittedFeedback thread={thread} job={job} />
          <p className="text-[11px] leading-5 text-muted-foreground">
            {activeWork
              ? 'This feedback is outside the current request. Send it after the current work finishes.'
              : role === 'owner'
                ? 'Send the remaining feedback to request another agent run.'
                : 'A project owner must send this feedback to request an agent run.'}
          </p>
        </div>
      ) : null}
      {role !== 'viewer' ? (
        <form
          className="grid shrink-0 gap-3 border-t bg-card px-5 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim())
              void work('reply', async () => {
                await onReply(draft);
                setDraft('');
              });
          }}
        >
          <Label htmlFor={`reply-${thread.id}`} className="sr-only">
            Reply
          </Label>
          <Textarea
            id={`reply-${thread.id}`}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
            }}
            placeholder="Reply…"
            className="max-h-32 min-h-16 resize-none overflow-y-auto text-xs"
            maxLength={8000}
            required
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1">
              {role === 'owner' ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy || activeWork}
                  onClick={() => void work('send', onSend)}
                >
                  {pending === 'send' ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <Bot className="size-3" />
                  )}
                  {pending === 'send'
                    ? 'Sending to agent…'
                    : job && unsubmitted
                      ? 'Send remaining feedback'
                      : 'Send to agent'}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() => void work('resolve', onResolve)}
              >
                <Check className="size-3" />
                {pending === 'resolve'
                  ? 'Saving…'
                  : thread.status === 'open'
                    ? 'Resolve'
                    : 'Reopen'}
              </Button>
              {role === 'owner' &&
              onCancel &&
              job &&
              (['queued', 'running'].includes(job.status) ||
                Boolean(job.delivery?.details.remaining.length)) ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => void work('cancel', onCancel)}
                >
                  {pending === 'cancel' ? 'Cancelling…' : 'Cancel work'}
                </Button>
              ) : null}
            </div>
            <Button size="sm" type="submit" disabled={busy || !draft.trim()}>
              {pending === 'reply' ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Send className="size-3" />
              )}
              {pending === 'reply' ? 'Replying…' : 'Reply'}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
