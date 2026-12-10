import type { Member, Project, User } from '../../shared/models.js';
import { memberSchema, projectSchema, publicUserSchema } from '../lib/schemas.js';
import { array, number, parser, record, string } from '../lib/validate.js';

export type Account = User;
export type ProjectWithRole = Project & { role: string; openThreadCount?: number | undefined };
export type MemberWithUser = Member & { user: User };
export interface AgentCredential {
  id: string;
  name: string;
  expiresAt: number;
  createdAt: string;
}

export const projectListSchema = parser<ProjectWithRole[]>((input) =>
  array(input, (item) => {
    const data = record(item);
    return {
      ...projectSchema.parse(data),
      role: string(data.role),
      ...(data.openThreadCount !== undefined
        ? { openThreadCount: number(data.openThreadCount, { int: true, min: 0 }) }
        : {}),
    };
  }),
);

export const memberListSchema = parser<MemberWithUser[]>((input) =>
  array(input, (item) => {
    const data = record(item);
    return { ...memberSchema.parse(data), user: publicUserSchema.parse(data.user) };
  }),
);

export const agentListSchema = parser<AgentCredential[]>((input) =>
  array(input, (item) => {
    const data = record(item);
    return {
      id: string(data.id),
      name: string(data.name),
      expiresAt: number(data.expiresAt),
      createdAt: string(data.createdAt),
    };
  }),
);
