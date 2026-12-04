import type { Request, Response } from 'express';

import { AppError } from '../../shared/errors.js';
import { displayView, verifyDisplayToken } from './tickets.service.js';

/**
 * R15 — waiting-room display. Authenticated with a dedicated display token
 * (NOT a user session), so it is mounted BEFORE the user-authenticated
 * clinics router and never returns patient names — only called numbers
 * and the room (doctor).
 */
export async function display(req: Request, res: Response): Promise<void> {
  const { id } = req.params as unknown as { id: string };
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  if (scheme !== 'Bearer' || !token) throw AppError.unauthorized('Display token required');
  await verifyDisplayToken(id, token);
  res.json({ data: await displayView(id) });
}
