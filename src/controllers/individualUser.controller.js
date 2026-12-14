import crypto from 'crypto';
import { promisify } from 'util';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { IndividualUser } from '../Models/individualUser.model.js';
import { BLEDevice } from '../Models/bleDevice.model.js';
import { GeotagFence } from '../Models/geotagFence.model.js';
import { authCache } from '../middleware/auth.middleware.js';

const ObjectId = mongoose.Types.ObjectId;
const scrypt = promisify(crypto.scrypt);

const JWT_SECRET = () => process.env.JWT_SECRET || 'default_credence_secret_key';
const JWT_EXPIRES_IN = () => process.env.INDIVIDUAL_JWT_EXPIRES_IN || '30d';
const MIN_PASSWORD_LENGTH = 6;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scrypt(password, salt, 64);
  return `${salt}:${derived.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hashHex] = stored.split(':');
  const expected = Buffer.from(hashHex, 'hex');
  const derived = await scrypt(password, salt, expected.length);
  return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
}

function signToken(user) {
  // Same secret + payload shape the shared auth middleware already understands
  return jwt.sign(
    {
      id: String(user._id),
      username: user.username,
      role: 'individual',
      loginAccess: true,
    },
    JWT_SECRET(),
    { expiresIn: JWT_EXPIRES_IN() }
  );
}

function publicUser(user) {
  return {
    _id: user._id,
    name: user.name,
    username: user.username,
    email: user.email || null,
    mobileNo: user.mobileNo || null,
    role: 'individual',
    Notification: user.Notification,
    createdAt: user.createdAt,
  };
}

function publicDevice(d) {
  return {
    _id: d._id,
    name: d.name,
    sn: d.sn,
    mac: d.mac,
    model: d.model,
    category: d.category,
    status: d.status,
    battery: d.battery,
    batteryStatus: d.batteryStatus,
    lastLocation: d.lastLocation,
    lastUpdate: d.lastUpdate,
    boundAt: d.boundAt,
    isActive: d.isActive,
  };
}

const USERNAME_REGEX = /^[a-z0-9._-]{3,30}$/;

function normalizeUsername(raw) {
  return String(raw || '').trim().toLowerCase();
}

/** Guard: only individual-app users may call these endpoints */
export function requireIndividual(req, res, next) {
  if (req.user?.role !== 'individual') {
    return res.status(403).json({ success: false, message: 'Only individual app users can access this endpoint' });
  }
  next();
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

/**
 * POST /api/individual/auth/register
 * body: { name, username, password, email?, mobileNo?, fcmToken? }
 */
export async function registerIndividual(req, res) {
  try {
    const { name, password, fcmToken } = req.body || {};
    const username = normalizeUsername(req.body?.username);
    const email = req.body?.email ? String(req.body.email).trim().toLowerCase() : undefined;
    const mobileNo = req.body?.mobileNo ? String(req.body.mobileNo).trim() : undefined;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, message: 'Name is required' });
    }
    if (!USERNAME_REGEX.test(username)) {
      return res.status(400).json({
        success: false,
        message: 'Username must be 3-30 characters: letters, numbers, . _ -',
      });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Invalid email address' });
    }
    if (!password || String(password).length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ success: false, message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    }

    const existing = await IndividualUser.findOne({ username }).lean();
    if (existing) {
      return res.status(409).json({ success: false, message: 'Username is already taken' });
    }

    const user = await IndividualUser.create({
      name: String(name).trim(),
      username,
      email,
      mobileNo,
      password: await hashPassword(String(password)),
      fcmToken: fcmToken ? [String(fcmToken)] : [],
      lastLoginAt: new Date(),
    });

    return res.status(201).json({
      success: true,
      message: 'Account created successfully',
      token: signToken(user),
      user: publicUser(user),
    });
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(409).json({ success: false, message: 'Username is already taken' });
    }
    if (err?.name === 'ValidationError') {
      return res.status(400).json({ success: false, message: err.message });
    }
    console.error('[Individual Register Error]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
}

/**
 * GET /api/individual/auth/check-username?username=rahul01
 * Public: lets the app show "available" / "taken" while the user types.
 */
export async function checkUsername(req, res) {
  try {
    const username = normalizeUsername(req.query?.username);

    if (!USERNAME_REGEX.test(username)) {
      return res.status(200).json({
        success: true,
        username,
        valid: false,
        available: false,
        message: 'Username must be 3-30 characters: letters, numbers, . _ -',
      });
    }

    const taken = await IndividualUser.exists({ username });
    if (!taken) {
      return res.status(200).json({ success: true, username, valid: true, available: true, message: 'available' });
    }

    // Offer a few free alternatives
    const base = username.slice(0, 26);
    const candidates = new Set();
    while (candidates.size < 8) {
      candidates.add(`${base}${Math.floor(100 + Math.random() * 9900)}`);
    }
    const takenAlternatives = await IndividualUser.find({ username: { $in: [...candidates] } })
      .select('username')
      .lean();
    const takenSet = new Set(takenAlternatives.map((u) => u.username));
    const suggestions = [...candidates].filter((c) => !takenSet.has(c)).slice(0, 3);

    return res.status(200).json({
      success: true,
      username,
      valid: true,
      available: false,
      message: 'Username is already taken',
      suggestions,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

/**
 * POST /api/individual/auth/login
 * body: { username, password, fcmToken? }
 */
export async function loginIndividual(req, res) {
  try {
    const { password, fcmToken } = req.body || {};
    const username = normalizeUsername(req.body?.username);

    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Username and password are required' });
    }

    const user = await IndividualUser.findOne({ username }).select('+password');
    if (!user || !(await verifyPassword(String(password), user.password))) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }
    if (!user.Active) {
      return res.status(401).json({ success: false, message: 'Your login access is denied' });
    }

    const update = { $set: { lastLoginAt: new Date() } };
    if (fcmToken) update.$addToSet = { fcmToken: String(fcmToken) };
    await IndividualUser.updateOne({ _id: user._id }, update);

    return res.status(200).json({
      success: true,
      message: 'Login successful',
      token: signToken(user),
      user: publicUser(user),
    });
  } catch (err) {
    console.error('[Individual Login Error]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
}

/**
 * POST /api/individual/auth/logout
 * body: { fcmToken? } - removes this phone's push token
 */
export async function logoutIndividual(req, res) {
  try {
    const { fcmToken } = req.body || {};
    if (fcmToken) {
      await IndividualUser.updateOne({ _id: req.user.id }, { $pull: { fcmToken: String(fcmToken) } });
    }
    authCache.del(req.user.id);
    return res.status(200).json({ success: true, message: 'Logged out successfully' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

/** GET /api/individual/me */
export async function getMyProfile(req, res) {
  try {
    const user = await IndividualUser.findById(req.user.id).lean();
    if (!user || !user.Active) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    const deviceCount = await BLEDevice.countDocuments({ ownerId: user._id });
    return res.status(200).json({ success: true, user: { ...publicUser(user), deviceCount } });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

/** PUT /api/individual/me  body: { name?, Notification? } */
export async function updateMyProfile(req, res) {
  try {
    const update = {};
    if (req.body?.name !== undefined) {
      if (!String(req.body.name).trim()) {
        return res.status(400).json({ success: false, message: 'Name cannot be empty' });
      }
      update.name = String(req.body.name).trim();
    }
    if (req.body?.Notification !== undefined) update.Notification = Boolean(req.body.Notification);

    const user = await IndividualUser.findByIdAndUpdate(req.user.id, { $set: update }, { returnDocument: 'after' }).lean();
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });

    return res.status(200).json({ success: true, message: 'Profile updated', user: publicUser(user) });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

/** PUT /api/individual/me/password  body: { currentPassword, newPassword } */
export async function changeMyPassword(req, res) {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword || String(newPassword).length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        success: false,
        message: `currentPassword and newPassword (min ${MIN_PASSWORD_LENGTH} characters) are required`,
      });
    }

    const user = await IndividualUser.findById(req.user.id).select('+password');
    if (!user || !(await verifyPassword(String(currentPassword), user.password))) {
      return res.status(401).json({ success: false, message: 'Current password is incorrect' });
    }

    user.password = await hashPassword(String(newPassword));
    await user.save();
    return res.status(200).json({ success: true, message: 'Password changed successfully' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

/** POST /api/individual/fcm-token  body: { fcmToken } */
export async function registerFcmToken(req, res) {
  try {
    const { fcmToken } = req.body || {};
    if (!fcmToken) return res.status(400).json({ success: false, message: 'fcmToken is required' });
    await IndividualUser.updateOne({ _id: req.user.id }, { $addToSet: { fcmToken: String(fcmToken) } });
    return res.status(200).json({ success: true, message: 'FCM token registered' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

// ---------------------------------------------------------------------------
// Device binding
// ---------------------------------------------------------------------------

/** GET /api/individual/devices - devices bound to the logged-in user */
export async function getMyDevices(req, res) {
  try {
    const devices = await BLEDevice.find({ ownerId: new ObjectId(req.user.id) }).sort({ boundAt: -1 }).lean();
    return res.status(200).json({ success: true, total: devices.length, devices: devices.map(publicDevice) });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

/**
 * POST /api/individual/devices/bind
 * body: { sn, name? }
 * Binds an unassigned device (not owned by anyone, not in any school) to the user.
 */
export async function bindDevice(req, res) {
  try {
    const sn = String(req.body?.sn || '').trim();
    const name = req.body?.name ? String(req.body.name).trim() : null;
    if (!sn) return res.status(400).json({ success: false, message: 'Device serial number (sn) is required' });

    const ownerId = new ObjectId(req.user.id);
    const device = await BLEDevice.findOne({ sn }).lean();
    if (!device) {
      return res.status(404).json({ success: false, message: 'Device not found. Please check the serial number.' });
    }
    if (device.ownerId && String(device.ownerId) === String(ownerId)) {
      return res.status(200).json({ success: true, message: 'Device is already bound to your account', device: publicDevice(device) });
    }
    if (device.ownerId || device.schoolId || device.branchId || device.supervisorId || device.childId) {
      return res.status(409).json({ success: false, message: 'This device is already bound to another account' });
    }

    // Atomic claim: only succeeds if the device is still unassigned
    const updated = await BLEDevice.findOneAndUpdate(
      { _id: device._id, ownerId: null, schoolId: null, branchId: null, supervisorId: null, childId: null },
      {
        $set: {
          ownerId,
          boundAt: new Date(),
          isActive: true,
          fenceStates: [],
          ...(name ? { name } : {}),
        },
      },
      { returnDocument: 'after' }
    ).lean();

    if (!updated) {
      return res.status(409).json({ success: false, message: 'This device is already bound to another account' });
    }

    return res.status(200).json({ success: true, message: 'Device bound successfully', device: publicDevice(updated) });
  } catch (err) {
    console.error('[Bind Device Error]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
}

/** PUT /api/individual/devices/:id  body: { name } - rename own device */
export async function renameMyDevice(req, res) {
  try {
    const { id } = req.params;
    const name = String(req.body?.name || '').trim();
    if (!ObjectId.isValid(id)) return res.status(400).json({ success: false, message: 'Invalid device id' });
    if (!name) return res.status(400).json({ success: false, message: 'Name is required' });

    const device = await BLEDevice.findOneAndUpdate(
      { _id: new ObjectId(id), ownerId: new ObjectId(req.user.id) },
      { $set: { name } },
      { returnDocument: 'after' }
    ).lean();
    if (!device) return res.status(404).json({ success: false, message: 'Device not found in your account' });

    return res.status(200).json({ success: true, message: 'Device renamed', device: publicDevice(device) });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

/** DELETE /api/individual/devices/:id/unbind - release own device */
export async function unbindDevice(req, res) {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) return res.status(400).json({ success: false, message: 'Invalid device id' });

    const ownerId = new ObjectId(req.user.id);
    const device = await BLEDevice.findOneAndUpdate(
      { _id: new ObjectId(id), ownerId },
      { $set: { ownerId: null, boundAt: null, fenceStates: [] } },
      { returnDocument: 'after' }
    ).lean();
    if (!device) return res.status(404).json({ success: false, message: 'Device not found in your account' });

    // Detach the device from this user's geofences
    await GeotagFence.updateMany({ ownerId }, { $pull: { devices: device._id } });

    return res.status(200).json({ success: true, message: 'Device unbound successfully' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}
