import { z } from 'zod';

// Whitelist schemas: anything not listed is silently STRIPPED from the input,
// so `role`, `isActive`, `failedLogins`… can never be injected by a client
// (cahier section 2: "Le rôle n'est jamais accepté depuis le corps").
const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Enter a valid email address'));

const passwordField = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password must be at most 72 characters');

export const registerSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(60),
    email: emailField,
    password: passwordField,
    phone: z.string().trim().min(8).max(20).optional(),
  }),
});

export const loginSchema = z.object({
  body: z.object({
    email: emailField,
    password: z.string().min(1, 'Password is required').max(72),
  }),
});

export const refreshSchema = z.object({
  body: z.object({
    refreshToken: z.string().min(20),
  }),
});

export const changePasswordSchema = z.object({
  body: z.object({
    currentPassword: z.string().min(1, 'Current password is required').max(72),
    newPassword: passwordField,
    // Optional: when provided, this device's session survives the change.
    refreshToken: z.string().min(20).optional(),
  }),
});

// 23.1 — forgot / reset password.
export const forgotPasswordSchema = z.object({
  body: z.object({
    email: emailField,
  }),
});

export const resetPasswordSchema = z.object({
  body: z.object({
    token: z.string().min(20).max(200),
    password: passwordField,
  }),
});
