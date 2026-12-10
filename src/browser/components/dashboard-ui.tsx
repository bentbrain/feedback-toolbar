import type { ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../lib/utils.js';
import { Button } from './ui/button.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card.js';

export function PageHeading({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-[28px] font-medium tracking-[-1px] sm:text-[30px]">{title}</h1>
        {description ? (
          <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {children}
    </div>
  );
}

export function Section({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn('min-w-0 gap-0 rounded-xl py-0 shadow-none', className)}>
      <CardHeader className="border-b px-6 py-5">
        <CardTitle className="text-base font-medium">{title}</CardTitle>
        {description ? <CardDescription className="text-xs">{description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="p-6">{children}</CardContent>
    </Card>
  );
}

export function Code({ children, copy = true }: { children: string; copy?: boolean }) {
  return (
    <div className="relative">
      <pre
        className={cn(
          'overflow-x-auto whitespace-pre-wrap break-all rounded-lg border bg-muted/40 p-4 font-mono text-[11px] leading-6 text-secondary-foreground',
          copy && 'pr-12',
        )}
      >
        {children}
      </pre>
      {copy ? (
        <Button
          variant="ghost"
          size="icon-xs"
          className="absolute right-2 top-2 text-muted-foreground"
          aria-label="Copy code"
          onClick={() =>
            void navigator.clipboard.writeText(children).then(
              () => toast.success('Copied to clipboard.'),
              () => toast.error('Could not access your clipboard.'),
            )
          }
        >
          <Copy className="size-3" />
        </Button>
      ) : null}
    </div>
  );
}
