import { Router } from 'express';

import * as controller from './display.controller.js';

/**
 * GET /api/v1/clinics/:id/display (cahier 21.4) — waiting-room screen.
 * Uses its own bearer display token (minted via POST /:id/display/token),
 * NOT a user account: the screen in the waiting room holds no patient data.
 */
const router = Router();

router.get('/:id/display', controller.display);

export default router;
