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
    customerPhone: { type: String, default: '' },
    customerCode: { type: String, default: '', index: true },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
    billNumber: { type: String, default: '' },
    billDate: { type: String, default: '' },
    billTime: { type: String, default: '' },
    branchName: { type: String, default: '' },
    billSlipUrl: { type: String, default: '' },
    locationPending: { type: Boolean, default: false },
    pickupLocation: {
      name: { type: String, required: true },
      address: { type: String, required: true },
      lat: { type: Number, required: true },
      lng: { type: Number, required: true },
    },
    deliveryLocation: {
      label: { type: String, default: 'HOME ADDRESS' },
      address: { type: String, default: '' },
      landmark: { type: String, default: '' },
      lat: { type: Number, default: null },
      lng: { type: Number, default: null },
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
    deliveryOtp: { type: String, default: '' },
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
