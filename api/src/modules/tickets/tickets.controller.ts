import type { Request, Response } from 'express';

import { AppError } from '../../shared/errors.js';
import { zonedDay, now } from '../../shared/clock.js';
import { openStream } from './realtime.js';
import { queueSnapshot } from './queue-view.js';
import * as service from './tickets.service.js';
import { Clinic } from '../clinics/clinic.model.js';
import { listAuditLogs } from '../audit/audit.service.js';
import { listClinicDay } from '../appointments/appointments.service.js';

type AuthUser = NonNullable<Request['user']>;

function user(req: Request): AuthUser {
  if (!req.user) throw AppError.unauthorized();
  return req.user;
}

function requireStaff(req: Request): AuthUser & { clinicId: string } {
  const u = user(req);
  if (!u.clinicId) throw AppError.forbidden('Staff account required');
  return u as AuthUser & { clinicId: string };
}

// ---------- Patient ----------

export async function takeTicket(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const { ticket, position } = await service.takeTicket(user(req).id, id);
  res.status(201).json({ data: { id: ticket._id.toString(), day: ticket.day, ...position } });
}

export async function myTicket(req: Request, res: Response): Promise<void> {
  const { clinicId } = res.locals.validated!.query as unknown as { clinicId?: string };
  const { ticket, position } = await service.myTicket(user(req).id, clinicId);
  res.json({ data: { id: ticket._id.toString(), clinicId: ticket.clinicId.toString(), day: ticket.day, ...position } });
}

export async function cancelMyTicket(req: Request, res: Response): Promise<void> {
  const { clinicId } = res.locals.validated!.query as unknown as { clinicId?: string };
  await service.cancelMyTicket(user(req).id, clinicId);
  res.status(204).send();
}

// ---------- Patient SSE (section 9) ----------

export async function myTicketStream(req: Request, res: Response): Promise<void> {
  const u = user(req);
  const ticket = await service.myTicket(u.id); // 404 when no active ticket — before headers
  const day = ticket.ticket.day;
  const clinicId = ticket.ticket.clinicId.toString();

  openStream(req, res, { kind: 'PATIENT', userId: u.id, clinicId, day });
  // Initial private snapshot (recomputed, never another patient's data).
  res.write(`event: position\ndata: ${JSON.stringify(ticket.position)}\n\n`);
}

// ---------- Staff ----------

export async function callNext(req: Request, res: Response): Promise<void> {
  const u = requireStaff(req);
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const { doctorId } = res.locals.validated!.body as unknown as { doctorId?: string };
  const { dto, position } = await service.callNext(u, id, doctorId ?? null);
  res.json({ data: { ...dto, ...position } });
}

export async function done(req: Request, res: Response): Promise<void> {
  const u = user(req);
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const { dto } = await service.markDone(u, id);
  res.json({ data: dto });
}

export async function absent(req: Request, res: Response): Promise<void> {
  const u = user(req);
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const { dto } = await service.markAbsent(u, id);
  res.json({ data: dto });
}

export async function recall(req: Request, res: Response): Promise<void> {
  const u = requireStaff(req);
  const { id } = res.locals.validated!.params as unknown as { id: string };
  res.json({ data: await service.recall(u, id) });
}

export async function revert(req: Request, res: Response): Promise<void> {
  const u = requireStaff(req);
  const { id } = res.locals.validated!.params as unknown as { id: string };
  res.json({ data: await service.revertCall(u, id) });
}

export async function walkIn(req: Request, res: Response): Promise<void> {
  const u = requireStaff(req);
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const body = res.locals.validated!.body as unknown as { fullName: string; phone?: string };
  res.status(201).json({ data: await service.walkInTicket(u, id, body) });
}

export async function pause(req: Request, res: Response): Promise<void> {
  const u = requireStaff(req);
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const body = res.locals.validated!.body as unknown as { paused: boolean; reason?: string };
  res.json({ data: await service.setQueuePause(u, id, body.paused, body.reason ?? null) });
}

export async function queueList(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const { page, limit } = res.locals.validated!.query as unknown as { page: number; limit: number };
  res.json(await service.clinicQueue(id, page, limit));
}

export async function stats(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  res.json({ data: await service.queueStats(id) });
}

export async function queueStream(req: Request, res: Response): Promise<void> {
  const u = requireStaff(req);
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const clinic = await Clinic.findById(id).lean();
  if (!clinic) throw AppError.notFound('Clinic not found');
  const day = zonedDay(now(), clinic.timezone);

  openStream(req, res, { kind: 'STAFF', userId: u.id, clinicId: id, day });
  res.write(`event: queue\ndata: ${JSON.stringify(await queueSnapshot(id, day))}\n\n`);
}

export async function checkIn(req: Request, res: Response): Promise<void> {
  const u = requireStaff(req);
  const { id, aid } = res.locals.validated!.params as unknown as { id: string; aid: string };
  const { dto } = await service.checkInAppointment(u, id, aid);
  res.status(201).json({ data: dto });
}

export async function checkInQr(req: Request, res: Response): Promise<void> {
  const u = requireStaff(req);
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const { token } = res.locals.validated!.body as unknown as { token: string };
  const { dto } = await service.checkInByQr(u, id, token);
  res.status(201).json({ data: dto });
}

export async function auditTrail(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const { page, limit, action } = res.locals.validated!.query as unknown as { page: number; limit: number; action?: string };
  res.json(await listAuditLogs({ clinicId: id, action, page, limit }));
}

export async function dayAppointments(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const { date, page, limit } = res.locals.validated!.query as unknown as { date: string; page: number; limit: number };
  res.json(await listClinicDay(id, date, page, limit));
}

export async function displayToken(req: Request, res: Response): Promise<void> {
  const u = requireStaff(req);
  const { id } = res.locals.validated!.params as unknown as { id: string };
  if (u.clinicId !== id) throw AppError.forbidden('You can only act within your own clinic');
  res.json({ data: await service.signDisplayToken(id) });
}
