import { Router } from 'express';

import { authenticate } from '../../shared/authenticate.js';
import { authorize } from '../../shared/authorize.js';
import { validate } from '../../shared/validate.js';
import * as controller from './admin.controller.js';
import {
  adminAuditSchema,
  confirmUploadSchema,
  createClinicSchema,
  createDoctorSchema,
  createStaffSchema,
  imageKindParamSchema,
  listUsersSchema,
  updateClinicSchema,
  updateScheduleSchema,
  updateUserSchema,
  uploadUrlSchema,
  userIdParamSchema,
} from './admin.schema.js';

// Mounted under /api/v1/admin — ADMIN only (R16).
const router = Router();
router.use(authenticate, authorize('ADMIN'));

router.get('/stats', controller.stats);
router.get('/users', validate(listUsersSchema), controller.listUsers);
router.post('/users', validate(createStaffSchema), controller.createUser);
router.patch('/users/:id', validate(updateUserSchema), controller.updateUser);
router.post('/users/:id/reset-password', validate(userIdParamSchema), controller.resetPassword);

router.post('/clinics', validate(createClinicSchema), controller.createClinic);
router.patch('/clinics/:id', validate(updateClinicSchema), controller.updateClinic);
router.post('/clinics/:id/doctors', validate(createDoctorSchema), controller.createDoctor);
router.post('/clinics/:id/images/upload-url', validate(uploadUrlSchema), controller.uploadUrl);
router.post('/clinics/:id/images/confirm', validate(confirmUploadSchema), controller.confirmUpload);
router.delete('/clinics/:id/images/:kind', validate(imageKindParamSchema), controller.deleteImage);
router.put('/doctors/:id/schedule', validate(updateScheduleSchema), controller.updateSchedule);

router.get('/audit-logs', validate(adminAuditSchema), controller.auditLogs);

export default router;
