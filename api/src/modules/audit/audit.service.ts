import { AuditLog, type AuditAction } from './audit-log.model.js';
import { pageMeta, type PageMeta } from '../../shared/pagination.js';

export async function listAuditLogs(filters: {
  clinicId: string;
  action?: string;
  page: number;
  limit: number;
}): Promise<{ data: unknown[]; meta: PageMeta }> {
  const filter: Record<string, unknown> = { clinicId: filters.clinicId };
  if (filters.action) filter.action = filters.action;

  const [items, total] = await Promise.all([
    AuditLog.find(filter)
      .sort({ at: -1 })
      .skip((filters.page - 1) * filters.limit)
      .limit(filters.limit)
      .populate<{ userId: { name: string; role: string } | null }>('userId', 'name role')
      .lean(),
    AuditLog.countDocuments(filter),
  ]);

  return {
    data: items.map((log) => ({
      id: log._id.toString(),
      action: log.action as AuditAction,
      at: log.at,
      by: log.userId ? { name: log.userId.name, role: log.userId.role } : null,
      ticketId: log.ticketId ? log.ticketId.toString() : null,
      appointmentId: log.appointmentId ? log.appointmentId.toString() : null,
      meta: log.meta ?? null,
    })),
    meta: pageMeta(total, filters.page, filters.limit),
  };
}

/** R21 — admin-wide journal (optional clinic/action filters). */
export async function listAdminAuditLogs(filters: {
  clinicId?: string;
  action?: string;
  page: number;
  limit: number;
}): Promise<{ data: unknown[]; meta: PageMeta }> {
  const filter: Record<string, unknown> = {};
  if (filters.clinicId) filter.clinicId = filters.clinicId;
  if (filters.action) filter.action = filters.action;

  const [items, total] = await Promise.all([
    AuditLog.find(filter)
      .sort({ at: -1 })
      .skip((filters.page - 1) * filters.limit)
      .limit(filters.limit)
      .populate<{ userId: { name: string; role: string } | null }>('userId', 'name role')
      .lean(),
    AuditLog.countDocuments(filter),
  ]);

  return {
    data: items.map((log) => ({
      id: log._id.toString(),
      action: log.action as AuditAction,
      at: log.at,
      by: log.userId ? { name: log.userId.name, role: log.userId.role } : null,
      clinicId: log.clinicId ? log.clinicId.toString() : null,
      ticketId: log.ticketId ? log.ticketId.toString() : null,
      appointmentId: log.appointmentId ? log.appointmentId.toString() : null,
      meta: log.meta ?? null,
    })),
    meta: pageMeta(total, filters.page, filters.limit),
  };
}
