import mongoose from 'mongoose';

const transactionSchema = new mongoose.Schema(
  {
    driverId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Driver',
      required: true,
      index: true,
    },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    title: { type: String, required: true },
    type: {
      type: String,
      enum: ['earning', 'payout', 'incentive'],
      default: 'earning',
    },
    amount: { type: Number, required: true },
    status: {
      type: String,
      enum: ['completed', 'pending'],
      default: 'completed',
    },
    reference: { type: String, default: '' },
  },
  { timestamps: true }
);

export default mongoose.model('Transaction', transactionSchema);
