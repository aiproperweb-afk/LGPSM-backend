import mongoose, { Schema, Document } from 'mongoose';

/** The number printed under a QR code: one for each pass, unique within its event. Rows outlive their pass, so a number is never reused. */
export interface ICardNumber extends Document {
  eventId: mongoose.Types.ObjectId;
  tokenHash: string;
  number: string;
}

const CardNumberSchema = new Schema<ICardNumber>(
  {
    eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
    tokenHash: { type: String, required: true },
    number: { type: String, required: true }
  },
  { timestamps: true }
);

CardNumberSchema.index({ eventId: 1, number: 1 }, { unique: true });
CardNumberSchema.index({ tokenHash: 1 }, { unique: true });

export const CardNumber = mongoose.model<ICardNumber>('CardNumber', CardNumberSchema);
