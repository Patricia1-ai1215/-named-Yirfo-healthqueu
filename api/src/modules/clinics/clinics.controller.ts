import type { Request, Response } from 'express';

import * as service from './clinics.service.js';
import type { ListClinicsFilters } from './clinics.service.js';

export async function list(req: Request, res: Response): Promise<void> {
  const query = res.locals.validated!.query as unknown as ListClinicsFilters;
  res.json(await service.listClinics(query));
}

export async function getOne(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  res.json({ data: await service.getClinic(id) });
}

export async function doctors(req: Request, res: Response): Promise<void> {
  const { id } = res.locals.validated!.params as unknown as { id: string };
  res.json(await service.listDoctors(id));
}
