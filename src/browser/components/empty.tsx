import type { ReactNode } from 'react';
import { MessageCircle } from 'lucide-react';
import {
  Empty as EmptyState,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from './ui/empty.js';

export function Empty({
  title,
  description,
  children,
  symbol,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
  symbol?: ReactNode;
}) {
  return (
    <EmptyState className="gap-3 px-5 py-12">
      <EmptyHeader className="gap-3">
        <EmptyMedia
          variant="icon"
          className="mb-1 size-12 rounded-2xl border bg-muted/50 text-secondary-foreground"
        >
          {symbol ?? <MessageCircle className="size-5" />}
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description ? (
          <EmptyDescription className="max-w-xs text-xs leading-6">{description}</EmptyDescription>
        ) : null}
      </EmptyHeader>
      {children ? <EmptyContent>{children}</EmptyContent> : null}
    </EmptyState>
  );
}
