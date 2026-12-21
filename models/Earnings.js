import mongoose from 'mongoose';

const earningsSchema = new mongoose.Schema(
  {
    driverId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Driver',
      required: true,
      index: true,
    },
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      default: null,
    },
    orderNumber: { type: String, default: '' },
    amount: { type: Number, required: true },
    bonusAmount: { type: Number, default: 0 },
    totalAmount: { type: Number, required: true },
    earnedAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true }
);

export default mongoose.model('Earnings', earningsSchema);
