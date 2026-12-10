import { Bot } from 'lucide-react';
import { cn } from '../lib/utils.js';
import { initials } from '../ui.js';
import { Avatar, AvatarFallback } from './ui/avatar.js';

export function Person({
  name,
  agent = false,
  small = false,
}: {
  name: string;
  agent?: boolean;
  small?: boolean;
}) {
  return (
    <Avatar className={cn('size-8', small && 'size-7')}>
      <AvatarFallback
        className={cn(
          'bg-secondary text-[10px] text-secondary-foreground',
          agent && 'rounded-lg text-primary',
        )}
      >
        {agent ? <Bot className="size-3.5" /> : initials(name)}
      </AvatarFallback>
    </Avatar>
  );
}
