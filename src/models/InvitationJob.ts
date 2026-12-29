import mongoose, { Schema } from 'mongoose';
import { DeliveryChannel } from './Invitation';

/**
 * A send that goes on by itself after the request that started it was answered. It is stored, not held in memory: the page can be closed, and
 * if the server doing it stops, another one (or the same one after a restart) carries on with the guests who are left.
 */
export interface InvitationJobResult {
  inviteeId?: unknown;
  invitationId?: unknown;
  status: 'SENT' | 'FAILED' | 'SKIPPED';
  failureReason?: string;
  emailStatus?: string;
  whatsappStatus?: string;
}

const InvitationJobSchema = new Schema({
  eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  userRole: { type: String, required: true },
  kind: { type: String, enum: ['SEND', 'RESEND'], required: true },
  channel: { type: String, enum: Object.values(DeliveryChannel) },
  /** the guests (SEND) or their invitations (RESEND) it was asked for */
  ids: { type: [Schema.Types.ObjectId], required: true },
  status: { type: String, enum: ['RUNNING', 'DONE', 'FAILED'], default: 'RUNNING', required: true },
  message: { type: String },
  results: { type: [new Schema({ inviteeId: Schema.Types.ObjectId, invitationId: Schema.Types.ObjectId, status: String, failureReason: String, emailStatus: String, whatsappStatus: String }, { _id: false })], default: [] },
  /** the server working on it says so every few seconds; one that has gone quiet is replaced */
  owner: { type: String },
  aliveAt: { type: Date, default: Date.now },
  starts: { type: Number, default: 1 },
  finishedAt: { type: Date }
}, { timestamps: true });

InvitationJobSchema.index({ eventId: 1, status: 1, createdAt: -1 });
InvitationJobSchema.index({ status: 1, aliveAt: 1 });
// only the progress of a send: the invitations themselves keep the record
InvitationJobSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });

export const InvitationJob = mongoose.model('InvitationJob', InvitationJobSchema);
