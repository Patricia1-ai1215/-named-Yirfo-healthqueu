import { z } from 'zod';

/**
 * Shared pagination contract (cahier section 7: ?page=&limit=, hard cap 50).
 * Every list endpoint composes this with its own filters.
 */
export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export interface PageMeta {
  page: number;
  limit: number;
  total: number;
  pages: number;
}

export function pageMeta(total: number, page: number, limit: number): PageMeta {
  return { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) };
}

/** Escapes user input before it touches a $regex filter. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
