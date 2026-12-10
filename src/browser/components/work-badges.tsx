import type { PublicJob, Thread } from '../../shared/models.js';
import { cn } from '../lib/utils.js';
import { Badge } from './ui/badge.js';

export type Work = PublicJob;

export function JobBadge({ job }: { job: Work }) {
  const delivery = job.delivery?.details;
  const label =
    delivery?.stage === 'verified'
      ? 'Verified in production'
      : job.attention === 'unclaimed'
        ? 'Waiting for runner'
        : job.attention === 'remaining'
          ? 'Work remaining'
          : job.status === 'failed'
            ? 'Run interrupted'
            : job.status === 'review'
              ? 'Ready for review'
              : job.status;
  return (
    <Badge
      variant="secondary"
      className={cn(
        'border-0 text-[10px]',
        delivery?.stage === 'verified'
          ? 'bg-green-50 text-green-800'
          : job.attention
            ? 'bg-orange-50 text-orange-700'
            : job.status === 'review'
              ? 'bg-indigo-50 text-indigo-600'
              : '',
      )}
    >
      {label}
    </Badge>
  );
}

export function UnsubmittedFeedback({ thread, job }: { thread: Thread; job?: Work | undefined }) {
  if (!thread.unsubmittedMessageCount) return null;
  return (
    <Badge variant="secondary" className="border-0 bg-orange-50 text-[10px] text-orange-700">
      {job ? 'New feedback not sent to agent' : 'Not sent to agent'}
    </Badge>
  );
}
