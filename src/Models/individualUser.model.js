import mongoose from 'mongoose';
import { dbConnections } from '../Database/db.js';

/**
 * Individual (B2C) users of the standalone BLE app.
 * Completely separate from the school hierarchy (Parent / School / Branch):
 * they register themselves, log in with their own credentials and bind
 * BLE devices directly to their own account (BLEDevice.ownerId).
 */
const individualUserSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    // Login id
    username: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
      match: [/^[a-z0-9._-]{3,30}$/, 'Username must be 3-30 characters: letters, numbers, . _ -'],
    },
    // Optional profile details (not used for login)
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: undefined,
    },
    mobileNo: {
      type: String,
      trim: true,
      default: undefined,
      match: [/^[6-9]\d{9}$/, 'Mobile number must be a valid 10 digit number'],
    },
    // scrypt hash in the form "salt:hash" (never returned to clients)
    password: {
      type: String,
      required: true,
      select: false,
    },
    role: {
      type: String,
      default: 'individual',
      immutable: true,
    },
    fcmToken: [{ type: String }],
    Notification: { type: Boolean, default: true },
    Active: { type: Boolean, default: true },
    lastLoginAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

export const IndividualUser = dbConnections.model('IndividualUser', individualUserSchema, 'individualusers');
export default IndividualUser;
