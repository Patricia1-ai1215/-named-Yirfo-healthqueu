import crypto from 'node:crypto';
import type { Types } from 'mongoose';

import argon2 from 'argon2';

import { AppError, ErrorCode } from '../../shared/errors.js';
import { writeAudit } from '../audit/audit-log.model.js';
import { listAdminAuditLogs } from '../audit/audit.service.js';
import { revokeAllForUser } from '../auth/token.service.js';
import { User, type IUser } from '../auth/user.model.js';
import { Clinic, type IClinic } from '../clinics/clinic.model.js';
import { Doctor, type IDoctor } from '../doctors/doctor.model.js';
import { pageMeta, type PageMeta } from '../../shared/pagination.js';

/**
 * Administration space (cahier section 23, rules R16–R21):
 * only ADMIN creates staff; roles never come from a public body; disabling an
 * account cuts access immediately; the last active admin is protected (R18);
 * temporary passwords are shown exactly once (R19).
 */

function toUserDTO(user: IUser & { _id: Types.ObjectId }) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
    clinicId: user.clinicId?.toString() ?? null,
    doctorId: user.doctorId?.toString() ?? null,
    isActive: user.isActive,
    mustChangePassword: user.mustChangePassword,
    createdBy: user.createdBy ?? null,
    createdAt: user.createdAt,
  };
}

function toClinicDTO(clinic: IClinic & { _id: Types.ObjectId }) {
  return {
    id: clinic._id.toString(),
    name: clinic.name,
    address: clinic.address,
    city: clinic.city,
    timezone: clinic.timezone,
    openingHours: clinic.openingHours,
    avgConsultationMinutesDefault: clinic.avgConsultationMinutesDefault,
    queuePaused: clinic.queuePaused,
    logoUrl: clinic.logoUrl ?? null,
    coverUrl: clinic.coverUrl ?? null,
  };
}

function toDoctorDTO(doctor: IDoctor & { _id: Types.ObjectId }) {
  return {
    id: doctor._id.toString(),
    clinicId: doctor.clinicId.toString(),
    userId: doctor.userId?.toString() ?? null,
    fullName: doctor.fullName,
    speciality: doctor.speciality,
    slotMinutes: doctor.slotMinutes,
    schedule: doctor.schedule,
  };
}

/** R19 — random readable temporary password, shown once. */
export function generateTemporaryPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(14);
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join('') + '9!';
}

async function assertClinicExists(clinicId: string | undefined): Promise<void> {
  if (!clinicId) return;
  const exists = await Clinic.exists({ _id: clinicId });
  if (!exists) throw AppError.validation('Unknown clinicId');
}

export async function listUsers(filters: { role?: string; clinicId?: string; page: number; limit: number }) {
  const filter: Record<string, unknown> = {};
  if (filters.role) filter.role = filters.role;
  if (filters.clinicId) filter.clinicId = filters.clinicId;

  const [items, total] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1 })
      .skip((filters.page - 1) * filters.limit)
      .limit(filters.limit)
      .lean(),
    User.countDocuments(filter),
  ]);
  return { data: items.map((u) => toUserDTO(u as IUser & { _id: Types.ObjectId })), meta: pageMeta(total, filters.page, filters.limit) };
}

export interface CreateStaffInput {
  name: string;
  email: string;
  role: 'RECEPTIONIST' | 'DOCTOR' | 'ADMIN';
  clinicId?: string;
  phone?: string;
  doctor?: { speciality: string; slotMinutes: number; schedule: { weekday: number; start: string; end: string }[] };
}

export async function createStaff(actor: { id: string; label: string }, input: CreateStaffInput) {
  if (input.role !== 'ADMIN' && !input.clinicId) {
    throw AppError.validation('clinicId is required for RECEPTIONIST and DOCTOR accounts');
  }
  await assertClinicExists(input.clinicId);

  const exists = await User.exists({ email: input.email });
  if (exists) throw AppError.emailTaken();

  const temporaryPassword = generateTemporaryPassword();
  const user = await User.create({
    name: input.name,
    email: input.email,
    passwordHash: await argon2.hash(temporaryPassword, { type: argon2.argon2id }),
    role: input.role,
    clinicId: input.clinicId ?? null,
    phone: input.phone ?? null,
    mustChangePassword: true, // R19: change required at first login
    createdBy: actor.label,
  });

  if (input.role === 'DOCTOR') {
    if (!input.doctor) {
      throw AppError.validation('A DOCTOR account requires the doctor profile (speciality, schedule)');
    }
    const profile = await Doctor.create({
      clinicId: input.clinicId,
      userId: user._id,
      fullName: input.name,
      speciality: input.doctor.speciality,
      slotMinutes: input.doctor.slotMinutes,
      schedule: input.doctor.schedule,
    });
    user.doctorId = profile._id;
    await user.save();
  }

  writeAudit({
    userId: actor.id,
    action: 'STAFF_CREATED',
    targetUserId: user._id.toString(),
    meta: { role: input.role, email: input.email },
  });

  return { user: toUserDTO(user), temporaryPassword };
}

export async function updateUser(actor: { id: string; label: string }, targetId: string, patch: { name?: string; clinicId?: string; isActive?: boolean }) {
  const target = await User.findById(targetId);
  if (!target) throw AppError.notFound('User not found');

  if (patch.clinicId) await assertClinicExists(patch.clinicId);

  // R18 — an admin cannot deactivate themselves, and the last active admin is protected.
  if (patch.isActive === false && target.role === 'ADMIN') {
    if (target._id.toString() === actor.id) {
      throw AppError.conflict('An administrator cannot deactivate their own account', ErrorCode.LAST_ADMIN);
    }
    const activeAdmins = await User.countDocuments({ role: 'ADMIN', isActive: true, _id: { $ne: target._id } });
    if (activeAdmins === 0) {
      throw AppError.conflict('The last active administrator cannot be deactivated', ErrorCode.LAST_ADMIN);
    }
  }

  if (patch.name !== undefined) target.name = patch.name;
  if (patch.clinicId !== undefined) target.clinicId = patch.clinicId as unknown as Types.ObjectId;
  if (patch.isActive !== undefined) target.isActive = patch.isActive;
  await target.save();

  // R17 — deactivation revokes every refresh token right away.
  if (patch.isActive === false) await revokeAllForUser(target._id.toString());

  writeAudit({
    userId: actor.id,
    action: 'STAFF_UPDATED',
    targetUserId: target._id.toString(),
    meta: { ...patch },
  });
  return toUserDTO(target);
}

export async function resetUserPassword(actor: { id: string; label: string }, targetId: string) {
  const target = await User.findById(targetId);
  if (!target) throw AppError.notFound('User not found');

  const temporaryPassword = generateTemporaryPassword();
  target.passwordHash = await argon2.hash(temporaryPassword, { type: argon2.argon2id });
  target.mustChangePassword = true;
  target.failedLogins = 0;
  target.lockedUntil = null;
  await target.save();

  await revokeAllForUser(target._id.toString());

  writeAudit({ userId: actor.id, action: 'PASSWORD_RESET', targetUserId: target._id.toString() });
  return { user: toUserDTO(target), temporaryPassword };
}

// ---- Clinics / doctors / schedules (US33) ----

export async function createClinic(input: {
  name: string;
  address: string;
  city: string;
  timezone?: string;
  openingHours: { weekday: number; open: string; close: string }[];
  avgConsultationMinutesDefault: number;
}) {
  const clinic = await Clinic.create(input);
  return toClinicDTO(clinic);
}

export async function updateClinic(clinicId: string, patch: Record<string, unknown>) {
  const clinic = await Clinic.findByIdAndUpdate(clinicId, { $set: patch }, { new: true }).lean();
  if (!clinic) throw AppError.notFound('Clinic not found');
  return toClinicDTO(clinic as IClinic & { _id: Types.ObjectId });
}

export async function createDoctorProfile(clinicId: string, input: {
  fullName: string;
  speciality: string;
  slotMinutes: number;
  schedule: { weekday: number; start: string; end: string }[];
}) {
  const clinic = await Clinic.findById(clinicId).lean();
  if (!clinic) throw AppError.notFound('Clinic not found');
  const doctor = await Doctor.create({ ...input, clinicId });
  return toDoctorDTO(doctor);
}

export async function updateSchedule(actor: { id: string }, doctorId: string, patch: {
  schedule: { weekday: number; start: string; end: string }[];
  slotMinutes?: number;
}) {
  const doctor = await Doctor.findById(doctorId);
  if (!doctor) throw AppError.notFound('Doctor not found');
  doctor.schedule = patch.schedule;
  if (patch.slotMinutes !== undefined) doctor.slotMinutes = patch.slotMinutes;
  await doctor.save();

  writeAudit({
    clinicId: doctor.clinicId.toString(),
    userId: actor.id,
    action: 'SCHEDULE_UPDATED',
    meta: { doctorId, slotMinutes: doctor.slotMinutes },
  });
  return toDoctorDTO(doctor);
}

export async function adminStats() {
  const [clinics, doctors, patients] = await Promise.all([
    Clinic.countDocuments({}),
    Doctor.countDocuments({}),
    User.countDocuments({ role: 'PATIENT' }),
  ]);
  return { clinics, doctors, patients };
}

export { listAdminAuditLogs, toClinicDTO, toDoctorDTO, toUserDTO };
