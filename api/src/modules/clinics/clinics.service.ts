import type { Types } from 'mongoose';

import { AppError } from '../../shared/errors.js';
import { escapeRegExp, pageMeta, type PageMeta } from '../../shared/pagination.js';
import { Clinic, type IClinic } from './clinic.model.js';
import { Doctor, type IDoctor } from '../doctors/doctor.model.js';
import { User } from '../auth/user.model.js';

// Patient-facing output. No internal keys, no staff data (cahier section 6:
// staff lists show patient name only; here patients see clinic facts only).
function toClinicDTO(clinic: IClinic & { _id: Types.ObjectId }) {
  return {
    id: clinic._id.toString(),
    name: clinic.name,
    address: clinic.address,
    city: clinic.city,
    openingHours: clinic.openingHours,
    logoUrl: clinic.logoUrl ?? null,
    coverUrl: clinic.coverUrl ?? null,
    queuePaused: clinic.queuePaused,
    pausedReason: clinic.queuePaused ? clinic.pausedReason ?? null : null,
  };
}

function toDoctorDTO(doctor: IDoctor & { _id: Types.ObjectId }) {
  return {
    id: doctor._id.toString(),
    clinicId: doctor.clinicId.toString(),
    fullName: doctor.fullName,
    speciality: doctor.speciality,
    slotMinutes: doctor.slotMinutes,
    schedule: doctor.schedule,
  };
}

export interface ListClinicsFilters {
  q?: string;
  city?: string;
  page: number;
  limit: number;
}

type ClinicFilter = {
  city?: RegExp;
  $text?: { $search: string };
};

export async function listClinics(
  filters: ListClinicsFilters,
): Promise<{ data: ReturnType<typeof toClinicDTO>[]; meta: PageMeta }> {
  const filter: ClinicFilter = {};
  if (filters.city) filter.city = new RegExp(`^${escapeRegExp(filters.city)}$`, 'i');
  if (filters.q) filter.$text = { $search: filters.q };

  const [items, total] = await Promise.all([
    Clinic.find(filter)
      .skip((filters.page - 1) * filters.limit)
      .limit(filters.limit)
      .sort({ name: 1 })
      .lean(),
    Clinic.countDocuments(filter),
  ]);

  return { data: items.map(toClinicDTO), meta: pageMeta(total, filters.page, filters.limit) };
}

export async function getClinic(clinicId: string) {
  const clinic = await Clinic.findById(clinicId).lean();
  if (!clinic) throw AppError.notFound('Clinic not found');
  return toClinicDTO(clinic as IClinic & { _id: Types.ObjectId });
}

export async function listDoctors(clinicId: string) {
  // A valid ObjectId for a clinic that does not exist is a 404 (cahier section 5).
  const clinic = await Clinic.exists({ _id: clinicId });
  if (!clinic) throw AppError.notFound('Clinic not found');

  const doctors = await Doctor.find({ clinicId }).sort({ fullName: 1 }).lean();
  const doctorIds = doctors.map((d) => d._id);
  const linkedUserIds = doctors
    .map((d) => d.userId)
    .filter((id): id is Types.ObjectId => Boolean(id));
  const deactivatedUsers = await User.find({
    isActive: false,
    $or: [
      ...(linkedUserIds.length ? [{ _id: { $in: linkedUserIds } }] : []),
      { doctorId: { $in: doctorIds } },
    ],
  })
    .select({ _id: 1, doctorId: 1 })
    .lean();
  const deactivatedUserIds = new Set(
    deactivatedUsers.map((u) => u._id.toString()),
  );
  const deactivatedDoctorIds = new Set(
    deactivatedUsers
      .map((u) => u.doctorId?.toString())
      .filter((id): id is string => Boolean(id)),
  );
  const activeDoctors = doctors.filter(
    (d) =>
      (!d.userId || !deactivatedUserIds.has(d.userId.toString())) &&
      !deactivatedDoctorIds.has(d._id.toString()),
  );
  return { data: activeDoctors.map((d) => toDoctorDTO(d as IDoctor & { _id: Types.ObjectId })) };
}
