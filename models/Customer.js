import mongoose from 'mongoose';

const customerSchema = new mongoose.Schema(
  {
    customerCode: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, default: '' },
    phone: { type: String, default: '' },
    savedAddress: { type: String, default: '' },
    savedLandmark: { type: String, default: '' },
    savedLat: { type: Number, default: null },
    savedLng: { type: Number, default: null },
    locationLink: { type: String, default: '' },
    locationSavedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Driver', default: null },
  },
  { timestamps: true }
);

export default mongoose.model('Customer', customerSchema);
