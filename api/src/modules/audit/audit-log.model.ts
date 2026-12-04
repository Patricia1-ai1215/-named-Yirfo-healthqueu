import { Schema, model, type Types } from 'mongoose';

/**
 * R13/R21 — audit trail for sensitive queue and administration actions.
 * Written fire-and-forget: an audit failure must never break the queue.
 * No personal data beyond operator ids and the touched ticket (cahier 8.4).
 */
export const AUDIT_ACTIONS = [
  'CALL_NEXT',
  'RECALL',
  'REVERT_CALL',
  'TICKET_DONE',
  'TICKET_ABSENT',
  'CHECK_IN',
  'CHECK_IN_QR',
  'QUEUE_PAUSE',
  'QUEUE_RESUME',
  'STAFF_CREATED',
  'STAFF_UPDATED',
  'PASSWORD_RESET',
  'SCHEDULE_UPDATED',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface IAuditLog {
  clinicId: Types.ObjectId | null;
  userId: Types.ObjectId | null;
  action: AuditAction;
  ticketId?: Types.ObjectId | null;
  appointmentId?: Types.ObjectId | null;
  targetUserId?: Types.ObjectId | null;
  meta?: Record<string, unknown> | null;
  at: Date;
}

const auditLogSchema = new Schema<IAuditLog>(
  {
    clinicId: { type: Schema.Types.ObjectId, ref: 'Clinic', default: null, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    action: { type: String, enum: [...AUDIT_ACTIONS], required: true },
    ticketId: { type: Schema.Types.ObjectId, ref: 'QueueTicket', default: null },
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment', default: null },
    targetUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    meta: { type: Schema.Types.Mixed, default: null },
    at: { type: Date, default: () => new Date() },
  },
  { timestamps: false },
);

// (clinicId, at) index — cahier section 21.5.
auditLogSchema.index({ clinicId: 1, at: -1 });

export const AuditLog = model<IAuditLog>('AuditLog', auditLogSchema);

export interface AuditEntry {
  clinicId?: string | null;
  userId?: string | null;
  action: AuditAction;
  ticketId?: string | null;
  appointmentId?: string | null;
  targetUserId?: string | null;
  meta?: Record<string, unknown> | null;
}

/** Fire-and-forget writer — never blocks or fails the business action. */
export function writeAudit(entry: AuditEntry): void {
  AuditLog.create({
    clinicId: entry.clinicId ?? null,
    userId: entry.userId ?? null,
    action: entry.action,
    ticketId: entry.ticketId ?? null,
    appointmentId: entry.appointmentId ?? null,
    targetUserId: entry.targetUserId ?? null,
    meta: entry.meta ?? null,
    at: new Date(),
  }).catch(() => undefined);
}
