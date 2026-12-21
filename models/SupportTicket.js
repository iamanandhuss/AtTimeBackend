import mongoose from 'mongoose';

const supportTicketSchema = new mongoose.Schema(
  {
    driverId: { type: mongoose.Schema.Types.ObjectId, ref: 'Driver', default: null },
    category: { type: String, required: true },
    orderNumber: { type: String, default: '' },
    subject: { type: String, required: true },
    description: { type: String, required: true },
    status: {
      type: String,
      enum: ['open', 'in_progress', 'resolved'],
      default: 'open',
    },
  },
  { timestamps: true }
);

export default mongoose.model('SupportTicket', supportTicketSchema);
