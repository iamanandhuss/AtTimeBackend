import mongoose from 'mongoose';

const orderSchema = new mongoose.Schema(
  {
    orderNumber: { type: String, required: true, index: true },
    driverId: { type: mongoose.Schema.Types.ObjectId, ref: 'Driver', default: null, index: true },
    status: {
      type: String,
      enum: ['available', 'assigned', 'accepted', 'picked_up', 'in_transit', 'delivered', 'cancelled'],
      default: 'available',
      index: true,
    },
    customerName: { type: String, required: true },
    customerPhone: { type: String, required: true },
    pickupLocation: {
      name: { type: String, required: true },
      address: { type: String, required: true },
      lat: { type: Number, required: true },
      lng: { type: Number, required: true },
    },
    deliveryLocation: {
      label: { type: String, default: 'HOME ADDRESS' },
      address: { type: String, required: true },
      landmark: { type: String, default: 'Saved customer location · GPS pin available' },
      lat: { type: Number, required: true },
      lng: { type: Number, required: true },
    },
    items: [
      {
        name: { type: String, required: true },
        quantity: { type: Number, default: 1 },
        price: { type: Number, default: 0 },
      },
    ],
    orderAmount: { type: Number, required: true },
    deliveryFee: { type: Number, default: 45 },
    paymentMethod: {
      type: String,
      enum: ['Paid Online', 'Cash on Delivery'],
      default: 'Paid Online',
    },
    paymentStatus: {
      type: String,
      enum: ['pending', 'paid', 'refunded'],
      default: 'paid',
    },
    pickupCode: { type: String, required: true },
    deliveryOtp: { type: String, required: true },
    distanceKm: { type: Number, default: 3.2 },
    etaMinutes: { type: Number, default: 12 },
    assignedAt: { type: Date, default: null },
    pickedUpAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    cancellationReason: { type: String, default: '' },
    rejectedBy: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Driver' }],
  },
  { timestamps: true }
);

export default mongoose.model('Order', orderSchema);
