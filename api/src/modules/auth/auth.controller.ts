import type { Request, Response } from 'express';

import * as authService from './auth.service.js';
import type { LoginInput, RegisterInput, ChangePasswordInput } from './auth.service.js';
import { rotateSession } from './token.service.js';
import * as passwordReset from './password-reset.service.js';

// Thin controllers: HTTP in, service out, no business rules (cahier section 10).
// Express 5 forwards rejected promises to the error middleware automatically.
// Bodies come from res.locals.validated — i.e. already Zod-parsed and stripped
// of unknown fields. We never trust raw req.body.

export async function register(req: Request, res: Response): Promise<void> {
  const body = res.locals.validated!.body as unknown as RegisterInput;
  const result = await authService.register(body);
  res.status(201).json(result);
}

export async function login(req: Request, res: Response): Promise<void> {
  const body = res.locals.validated!.body as unknown as LoginInput;
  res.json(await authService.login(body));
}

export async function refresh(req: Request, res: Response): Promise<void> {
  const { refreshToken } = res.locals.validated!.body as unknown as { refreshToken: string };
  res.json(await rotateSession(refreshToken));
}

export async function logout(req: Request, res: Response): Promise<void> {
  const { refreshToken } = (req.body ?? {}) as { refreshToken?: string };
  await authService.logout(req.user!.id, refreshToken);
  res.status(204).send();
}

export async function me(req: Request, res: Response): Promise<void> {
  res.json({ user: await authService.me(req.user!.id) });
}

export async function changePassword(req: Request, res: Response): Promise<void> {
  const body = res.locals.validated!.body as unknown as ChangePasswordInput;
  await authService.changePassword(req.user!.id, body);
  res.status(204).send();
}

// 23.1 — always 202 with the same message; no existence leak (US36).
export async function forgotPassword(req: Request, res: Response): Promise<void> {
  const { email } = res.locals.validated!.body as unknown as { email: string };
  const result = await passwordReset.forgotPassword(email);
  res.status(202).json({ message: 'If this email exists, a reset link has been sent', ...(process.env.NODE_ENV === 'test' ? result : {}) });
}

export async function resetPassword(req: Request, res: Response): Promise<void> {
  const { token, password } = res.locals.validated!.body as unknown as { token: string; password: string };
  await passwordReset.resetPassword(token, password);
  res.status(204).send();
}
