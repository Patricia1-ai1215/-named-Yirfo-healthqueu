import type { Request, Response } from 'express';

import { AppError } from '../../shared/errors.js';
import * as service from './admin.service.js';
import * as images from './image.service.js';

function actor(req: Request): { id: string; label: string } {
  if (!req.user) throw AppError.unauthorized();
  return { id: req.user.id, label: `admin:${req.user.id}` };
}

// ---- Staff accounts (R16–R19) ----

export async function listUsers(req: Request, res: Response): Promise<void> {
  const query = res.locals.validated!.query as unknown as { role?: string; clinicId?: string; page: number; limit: number };
  res.json(await service.listUsers(query));
}

export async function createUser(req: Request, res: Response): Promise<void> {
  const body = res.locals.validated!.body as unknown as Parameters<typeof service.createStaff>[1];
  const result = await service.createStaff(actor(req), body);
  // The temporary password is shown exactly once (R19).
  res.status(201).json({ data: result });
}

export async function updateUser(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const body = res.locals.validated!.body as unknown as { name?: string; clinicId?: string; isActive?: boolean };
  res.json({ data: await service.updateUser(actor(req), id, body) });
}

export async function resetPassword(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  res.json({ data: await service.resetUserPassword(actor(req), id) });
}

// ---- Clinics / doctors / schedules (US18/US33) ----

export async function createClinic(req: Request, res: Response): Promise<void> {
  const body = res.locals.validated!.body as unknown as Parameters<typeof service.createClinic>[0];
  res.status(201).json({ data: await service.createClinic(body) });
}

export async function updateClinic(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const body = res.locals.validated!.body as unknown as Record<string, unknown>;
  res.json({ data: await service.updateClinic(id, body) });
}

export async function createDoctor(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const body = res.locals.validated!.body as unknown as Parameters<typeof service.createDoctorProfile>[1];
  res.status(201).json({ data: await service.createDoctorProfile(id, body) });
}

export async function updateSchedule(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const body = res.locals.validated!.body as unknown as { schedule: { weekday: number; start: string; end: string }[]; slotMinutes?: number };
  res.json({ data: await service.updateSchedule(actor(req), id, body) });
}

// ---- Journal & overview (R13/R21) ----

export async function auditLogs(req: Request, res: Response): Promise<void> {
  const query = res.locals.validated!.query as unknown as { clinicId?: string; action?: string; page: number; limit: number };
  res.json(await service.listAdminAuditLogs(query));
}

export async function stats(_req: Request, res: Response): Promise<void> {
  res.json({ data: await service.adminStats() });
}

// ---- Clinic images (R26–R30) ----

export async function uploadUrl(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const body = res.locals.validated!.body as unknown as { kind: 'LOGO' | 'COVER'; contentType: 'image/jpeg' | 'image/png' | 'image/webp'; sizeBytes: number };
  res.json({ data: await images.createUploadUrl(actor(req).id, id, body) });
}

export async function confirmUpload(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const body = res.locals.validated!.body as unknown as { kind: 'LOGO' | 'COVER'; key: string };
  res.json({ data: await images.confirmUpload(actor(req).id, id, body.kind, body.key) });
}

export async function deleteImage(req: Request, res: Response): Promise<void> {
  const { id, kind } = res.locals.validated!.params as unknown as { id: string; kind: 'LOGO' | 'COVER' };
  await images.deleteImage(id, kind);
  res.status(204).send();
}
