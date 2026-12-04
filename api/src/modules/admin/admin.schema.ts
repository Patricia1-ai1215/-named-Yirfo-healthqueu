import { z } from 'zod';

import { listQuerySchema } from '../../shared/pagination.js';
import { HHMM_PATTERN } from '../../shared/clock.js';

const id24 = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

// ---- Staff accounts (R16: only ADMIN creates staff; role never from public body) ----

export const scheduleWindowSchema = z.object({
  weekday: z.number().int().min(0).max(6),
  start: z.string().regex(HHMM_PATTERN, 'start must be HH:MM'),
  end: z.string().regex(HHMM_PATTERN, 'end must be HH:MM'),
});

const overlappingWindows = (schedule: { weekday: number; start: string; end: string }[]) => {
  const byDay = new Map<number, { start: string; end: string }[]>();
  for (const w of schedule) {
    const list = byDay.get(w.weekday) ?? [];
    list.push({ start: w.start, end: w.end });
    byDay.set(w.weekday, list);
  }
  for (const windows of byDay.values()) {
    const sorted = [...windows].sort((a, b) => a.start.localeCompare(b.start));
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i]!.start < sorted[i - 1]!.end) return false;
    }
  }
  return true;
};

export const scheduleBody = z
  .array(scheduleWindowSchema)
  .max(21)
  .refine(overlappingWindows, 'Schedule windows must not overlap on the same weekday')
  .refine((s) => s.every((w) => w.start < w.end), 'start must be before end');

export const createStaffSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(60),
    email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address')),
    role: z.enum(['RECEPTIONIST', 'DOCTOR', 'ADMIN']),
    clinicId: id24.optional(),
    phone: z.string().trim().min(8).max(20).optional(),
    doctor: z
      .object({
        speciality: z.string().trim().min(2).max(80),
        slotMinutes: z.coerce.number().int().min(5).max(120).default(20),
        schedule: scheduleBody.default([]),
      })
      .optional(),
  }),
});

export const listUsersSchema = z.object({
  query: listQuerySchema.extend({
    role: z.enum(['PATIENT', 'RECEPTIONIST', 'DOCTOR', 'ADMIN']).optional(),
    clinicId: id24.optional(),
  }),
});

export const userIdParamSchema = z.object({
  params: z.object({ id: id24 }),
});

export const updateUserSchema = z.object({
  params: z.object({ id: id24 }),
  body: z
    .object({
      name: z.string().trim().min(2).max(60).optional(),
      clinicId: id24.optional(),
      isActive: z.boolean().optional(),
    })
    .refine((b) => Object.keys(b).length > 0, 'At least one field is required'),
});

// ---- Clinics ----

export const openingHoursSchema = z
  .array(
    z.object({
      weekday: z.number().int().min(0).max(6),
      open: z.string().regex(HHMM_PATTERN),
      close: z.string().regex(HHMM_PATTERN),
    }),
  )
  .max(21)
  .refine((h) => h.every((w) => w.open < w.close), 'open must be before close');

export const createClinicSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(120),
    address: z.string().trim().min(2).max(200),
    city: z.string().trim().min(2).max(80),
    timezone: z
      .string()
      .trim()
      .max(64)
      .refine((tz) => {
        try {
          new Intl.DateTimeFormat('en-CA', { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      }, 'Unknown IANA timezone')
      .default('Africa/Ouagadougou'),
    openingHours: openingHoursSchema.default([]),
    avgConsultationMinutesDefault: z.coerce.number().int().min(1).max(240).default(10),
  }),
});

export const updateClinicSchema = z.object({
  params: z.object({ id: id24 }),
  body: z
    .object({
      name: z.string().trim().min(2).max(120).optional(),
      address: z.string().trim().min(2).max(200).optional(),
      city: z.string().trim().min(2).max(80).optional(),
      timezone: z
        .string()
        .trim()
        .max(64)
        .refine((tz) => {
          try {
            new Intl.DateTimeFormat('en-CA', { timeZone: tz });
            return true;
          } catch {
            return false;
          }
        }, 'Unknown IANA timezone')
        .optional(),
      openingHours: openingHoursSchema.optional(),
      avgConsultationMinutesDefault: z.coerce.number().int().min(1).max(240).optional(),
    })
    .refine((b) => Object.keys(b).length > 0, 'At least one field is required'),
});

export const createDoctorSchema = z.object({
  params: z.object({ id: id24 }),
  body: z.object({
    fullName: z.string().trim().min(2).max(120),
    speciality: z.string().trim().min(2).max(80),
    slotMinutes: z.coerce.number().int().min(5).max(120).default(20),
    schedule: scheduleBody.default([]),
  }),
});

export const updateScheduleSchema = z.object({
  params: z.object({ id: id24 }),
  body: z.object({
    schedule: scheduleBody,
    slotMinutes: z.coerce.number().int().min(5).max(120).optional(),
  }),
});

export const adminAuditSchema = z.object({
  query: listQuerySchema.extend({
    clinicId: id24.optional(),
    action: z.string().trim().min(2).max(40).optional(),
  }),
});

// ---- Clinic images (R26–R30, section 26) ----

export const uploadUrlSchema = z.object({
  params: z.object({ id: id24 }),
  body: z.object({
    kind: z.enum(['LOGO', 'COVER']),
    contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
    sizeBytes: z.coerce.number().int().min(1),
  }),
});

export const confirmUploadSchema = z.object({
  params: z.object({ id: id24 }),
  body: z.object({
    kind: z.enum(['LOGO', 'COVER']),
    key: z.string().trim().min(8).max(200),
  }),
});

export const imageKindParamSchema = z.object({
  params: z.object({
    id: id24,
    kind: z.enum(['LOGO', 'COVER']),
  }),
});
