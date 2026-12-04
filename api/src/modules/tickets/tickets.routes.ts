import { Router } from 'express';

import { authenticate } from '../../shared/authenticate.js';
import { authorize } from '../../shared/authorize.js';
import { validate } from '../../shared/validate.js';
import * as controller from './tickets.controller.js';
import { myTicketQuerySchema, ticketIdParamSchema } from './tickets.schema.js';

// Mounted under /api/v1/tickets (cahier section 7). Object-level clinic and
// doctor scoping happens in the service (R5/R9) because :id is a ticket id.
const router = Router();
router.use(authenticate);

router.get('/me', authorize('PATIENT'), validate(myTicketQuerySchema), controller.myTicket);
router.get('/me/stream', authorize('PATIENT'), controller.myTicketStream);
router.delete('/me', authorize('PATIENT'), validate(myTicketQuerySchema), controller.cancelMyTicket);
router.post('/:id/done', authorize('RECEPTIONIST', 'DOCTOR'), validate(ticketIdParamSchema), controller.done);
router.post('/:id/absent', authorize('RECEPTIONIST'), validate(ticketIdParamSchema), controller.absent);
router.post('/:id/recall', authorize('RECEPTIONIST'), validate(ticketIdParamSchema), controller.recall);
router.post('/:id/revert', authorize('RECEPTIONIST'), validate(ticketIdParamSchema), controller.revert);

export default router;
