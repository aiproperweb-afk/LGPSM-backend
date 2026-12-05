import mongoose, { Document, Schema } from 'mongoose';

export enum ImportMode {
  REPLACE = 'REPLACE',
  APPEND = 'APPEND'
}

// One uploaded invitee list. A set is "locked" (derived, see inviteeSet.service) once an invitation from it has been
// dispatched; locked sets are never replaced or removed.
export interface IInviteeSet extends Document {
  eventId: mongoose.Types.ObjectId;
  /** Set when the list was uploaded for a single session */
  sessionId?: mongoose.Types.ObjectId | null;
  /** the uploaded file's name; what the app shows is worked out from the session and upload order (see listNames), unless renamed */
  name: string;
  /** true once someone renamed the list: their name is shown from then on */
  renamed?: boolean;
  mode: ImportMode;
  createdBy?: mongoose.Types.ObjectId;
  createdByRole?: string;
  /** Guests this upload added (rows that matched someone already on the event are not counted) */
  importedCount?: number;
  /** Guests of this list whose record belongs to an earlier list: people already on the event who were also in this file */
  memberIds?: mongoose.Types.ObjectId[];
  /** Set when the organizer deleted this (empty) list: it leaves the active lists but stays in the list history */
  removedAt?: Date | null;
  removedBy?: mongoose.Types.ObjectId | null;
  createdAt: Date;
}

const InviteeSetSchema = new Schema<IInviteeSet>(
  {
    eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true, index: true },
    sessionId: { type: Schema.Types.ObjectId, ref: 'Session', default: null },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    renamed: { type: Boolean, default: false },
    mode: { type: String, enum: Object.values(ImportMode), required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByRole: { type: String },
    importedCount: { type: Number, default: 0 },
    memberIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Invitee' }], default: [] },
    removedAt: { type: Date, default: null },
    removedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const InviteeSet = mongoose.model<IInviteeSet>('InviteeSet', InviteeSetSchema);
