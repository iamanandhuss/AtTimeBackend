import mongoose from 'mongoose';

const deliverySchema = new mongoose.Schema(
  {
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
      unique: true,
    },
    driverId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Driver',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['assigned', 'picked_up', 'verified', 'completed'],
      default: 'assigned',
    },
    checklistConfirmed: { type: Boolean, default: false },
    pickupConfirmedAt: { type: Date, default: null },
    otpVerified: { type: Boolean, default: false },
    otpVerifiedAt: { type: Date, default: null },
    proofPhotoUrl: { type: String, default: '' },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

export default mongoose.model('Delivery', deliverySchema);
