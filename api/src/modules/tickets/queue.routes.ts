import { Router } from 'express';

import { authorize, authorizeClinicScope } from '../../shared/authorize.js';
import { validate } from '../../shared/validate.js';
import * as controller from './tickets.controller.js';
import {
  auditLogsSchema,
  callNextSchema,
  clinicDayAppointmentsSchema,
  clinicParamSchema,
  queueListSchema,
  queuePauseSchema,
  walkInSchema,
} from './tickets.schema.js';
import { checkInSchema, qrCheckInSchema } from '../appointments/appointments.schema.js';

/**
 * Clinic-scoped queue routes — mounted INSIDE /api/v1/clinics (already behind
 * authenticate). authorizeClinicScope enforces R5: a receptionist of clinic A
 * can do nothing on clinic B.
 */
const router = Router();

// --- Patient self-service (R8 enforced on the server clock) ---
router.post('/:id/tickets', authorize('PATIENT'), validate(clinicParamSchema), controller.takeTicket);

// --- Reception (R5 scoped) ---
router.post('/:id/tickets/walk-in', authorize('RECEPTIONIST'), authorizeClinicScope(), validate(walkInSchema), controller.walkIn);
router.get('/:id/queue', authorize('RECEPTIONIST'), authorizeClinicScope(), validate(queueListSchema), controller.queueList);
router.get('/:id/queue/stats', authorize('RECEPTIONIST'), authorizeClinicScope(), validate(clinicParamSchema), controller.stats);
router.get('/:id/queue/stream', authorize('RECEPTIONIST'), authorizeClinicScope(), validate(clinicParamSchema), controller.queueStream);
router.post('/:id/queue/next', authorize('RECEPTIONIST'), authorizeClinicScope(), validate(callNextSchema), controller.callNext);
router.patch('/:id/queue', authorize('RECEPTIONIST'), authorizeClinicScope(), validate(queuePauseSchema), controller.pause);
router.post('/:id/appointments/:aid/check-in', authorize('RECEPTIONIST'), authorizeClinicScope(), validate(checkInSchema), controller.checkIn);
router.post('/:id/check-in/qr', authorize('RECEPTIONIST'), authorizeClinicScope(), validate(qrCheckInSchema), controller.checkInQr);
router.get('/:id/audit-logs', authorize('RECEPTIONIST'), authorizeClinicScope(), validate(auditLogsSchema), controller.auditTrail);
router.get('/:id/appointments', authorize('RECEPTIONIST'), authorizeClinicScope(), validate(clinicDayAppointmentsSchema), controller.dayAppointments);

// --- Waiting room screen token (R15) ---
router.post('/:id/display/token', authorize('RECEPTIONIST', 'ADMIN'), authorizeClinicScope(), validate(clinicParamSchema), controller.displayToken);

export default router;
