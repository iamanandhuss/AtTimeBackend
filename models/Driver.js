import mongoose from 'mongoose';

const driverSchema = new mongoose.Schema(
  {
    partnerId: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true },
    firstName: { type: String, required: true, trim: true },
    phone: { type: String, required: true },
    phoneDigits: { type: String, required: true, unique: true, index: true },
    email: { type: String, default: '' },
    avatarUrl: { type: String, default: '' },
    isOnline: { type: Boolean, default: true },
    vehicle: {
      type: { type: String, default: 'Two-wheeler' },
      number: { type: String, default: 'KL 01 AB 1234' },
      model: { type: String, default: 'Honda Activa 6G' },
    },
    documents: [
      {
        name: String,
        number: String,
        status: { type: String, default: 'Verified' },
      },
    ],
    preferences: {
      pushNotifications: { type: Boolean, default: true },
      soundAlerts: { type: Boolean, default: true },
      orderUpdates: { type: Boolean, default: true },
      payoutAlerts: { type: Boolean, default: true },
      locationAccess: { type: Boolean, default: true },
      shareLiveLocation: { type: Boolean, default: true },
      twoStepVerification: { type: Boolean, default: false },
      language: { type: String, default: 'English' },
    },
    rating: { type: Number, default: 4.9 },
    totalDeliveries: { type: Number, default: 0 },
    passwordHash: { type: String, default: '' },
    otpCode: { type: String, default: null },
    otpExpiresAt: { type: Date, default: null },
    tokenVersion: { type: Number, default: 0 },
    telegramId: { type: String, unique: true, sparse: true, index: true },
    telegramUsername: { type: String, default: '' },
    telegramChatId: { type: String, default: '' },
    role: { type: String, enum: ['admin', 'driver'], default: 'driver' },
    botState: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

export default mongoose.model('Driver', driverSchema);
