import type { Request, Response } from 'express';

import { AppError } from '../../shared/errors.js';
import * as service from './appointments.service.js';

function patientId(req: Request): string {
  if (!req.user) throw AppError.unauthorized();
  return req.user.id;
}

function actor(req: Request) {
  if (!req.user) throw AppError.unauthorized();
  return req.user;
}

export async function create(req: Request, res: Response): Promise<void> {
  const body = res.locals.validated!.body as unknown as { doctorId: string; date: string; startTime: string };
  res.status(201).json({ data: await service.bookAppointment(patientId(req), body) });
}

export async function mine(req: Request, res: Response): Promise<void> {
  const query = res.locals.validated!.query as unknown as {
    status?: string;
    page: number;
    limit: number;
  };
  res.json(await service.listMyAppointments(patientId(req), query));
}

export async function cancel(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  await service.cancelAppointment(patientId(req), id);
  res.status(204).send();
}

export async function patchStatus(req: Request, res: Response): Promise<void> {
  const user = actor(req);
  const { id } = res.locals.validated!.params as unknown as { id: string };
  const { status } = res.locals.validated!.body as unknown as { status: 'DONE' | 'NO_SHOW' };
  res.json({ data: await service.doctorPatchStatus({ id: user.id, doctorId: user.doctorId }, id, status) });
}

export async function qr(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  res.json({ data: await service.qrForOwnAppointment(patientId(req), id) });
}
