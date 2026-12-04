import { Router } from 'express';

import { authenticate } from '../../shared/authenticate.js';
import { authorize } from '../../shared/authorize.js';
import { validate } from '../../shared/validate.js';
import * as controller from './appointments.controller.js';
import {
  appointmentIdParamSchema,
  createAppointmentSchema,
  myAppointmentsSchema,
  patchAppointmentStatusSchema,
  qrParamSchema,
} from './appointments.schema.js';

// Mounted under /api/v1/appointments (cahier section 7).
const router = Router();
router.use(authenticate);

router.post('/', authorize('PATIENT'), validate(createAppointmentSchema), controller.create);
router.get('/me', authorize('PATIENT'), validate(myAppointmentsSchema), controller.mine);
router.delete('/:id', authorize('PATIENT'), validate(appointmentIdParamSchema), controller.cancel);
router.get('/:id/qr', authorize('PATIENT'), validate(qrParamSchema), controller.qr);
// US16 — the concerned doctor only (checked at object level in the service).
router.patch('/:id/status', authorize('DOCTOR'), validate(patchAppointmentStatusSchema), controller.patchStatus);

export default router;
