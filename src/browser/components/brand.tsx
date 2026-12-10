import { MessageCircle } from 'lucide-react';
import { cn } from '../lib/utils.js';

export function Brand({ small = false }: { small?: boolean }) {
  return (
    <div
      className={cn(
        'flex min-w-0 items-center gap-2.5 text-xl font-semibold tracking-tight',
        small && 'text-sm',
      )}
    >
      <span
        className={cn(
          'grid size-8 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground',
          small && 'size-7 rounded-lg',
        )}
      >
        <MessageCircle className="size-4" />
      </span>
      <span className="truncate">toolbar.bent.build</span>
    </div>
  );
}
