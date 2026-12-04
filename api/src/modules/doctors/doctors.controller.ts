import type { Request, Response } from 'express';

import { AppError } from '../../shared/errors.js';
import * as dayService from './day.service.js';
import type { BulkInputItem } from './day.service.js';
import type { SummaryRange } from './day.service.js';

function actor(req: Request): dayService.DoctorActor {
  if (!req.user) throw AppError.unauthorized();
  return { id: req.user.id, doctorId: req.user.doctorId, clinicId: req.user.clinicId };
}

export async function today(req: Request, res: Response): Promise<void> {
  res.json(await dayService.todayList(actor(req)));
}

export async function bulkStatus(req: Request, res: Response): Promise<void> {
  const body = res.locals.validated!.body as unknown as { items: BulkInputItem[] };
  res.json(await dayService.bulkStatus(actor(req), body.items));
}

export async function undoBatch(req: Request, res: Response): Promise<void> {
  const { id: batchId } = res.locals.validated!.params as unknown as { id: string };
  res.json(await dayService.undoBatch(actor(req), batchId));
}

export async function history(req: Request, res: Response): Promise<void> {
  const query = res.locals.validated!.query as unknown as {
    from: string;
    to: string;
    page: number;
    limit: number;
  };
  res.json(await dayService.history(actor(req), query));
}

export async function historySummary(req: Request, res: Response): Promise<void> {
  const { range } = res.locals.validated!.query as unknown as { range: SummaryRange };
  res.json(await dayService.historySummary(actor(req), range));
}
