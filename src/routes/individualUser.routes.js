import { Router } from 'express';
import { authenticateUser } from '../middleware/auth.middleware.js';
import {
  requireIndividual,
  checkUsername,
  registerIndividual,
  loginIndividual,
  logoutIndividual,
  getMyProfile,
  updateMyProfile,
  changeMyPassword,
  registerFcmToken,
  getMyDevices,
  bindDevice,
  renameMyDevice,
  unbindDevice,
} from '../controllers/individualUser.controller.js';

/**
 * Standalone (individual) app routes, mounted at /api/individual
 *
 * The token returned by register/login also works on the shared endpoints
 * (/api/ble-devices/live/:id, /api/ble-devices/:id/history, /api/ble-devices/live-all,
 * /api/geofences, /api/geofences/alerts), scoped to the user's own devices.
 */
const router = Router();

// Public
router.get('/auth/check-username', checkUsername);
router.post('/auth/register', registerIndividual);
router.post('/auth/login', loginIndividual);

// Protected (individual users only)
router.use(authenticateUser, requireIndividual);

router.post('/auth/logout', logoutIndividual);

router.get('/me', getMyProfile);
router.put('/me', updateMyProfile);
router.put('/me/password', changeMyPassword);
router.post('/fcm-token', registerFcmToken);

router.get('/devices', getMyDevices);
router.post('/devices/bind', bindDevice);
router.put('/devices/:id', renameMyDevice);
router.delete('/devices/:id/unbind', unbindDevice);

export default router;
