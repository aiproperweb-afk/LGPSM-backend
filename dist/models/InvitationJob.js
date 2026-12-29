"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.InvitationJob = void 0;
const mongoose_1 = __importStar(require("mongoose"));
const Invitation_1 = require("./Invitation");
const InvitationJobSchema = new mongoose_1.Schema({
    eventId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Event', required: true },
    userId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User', required: true },
    userRole: { type: String, required: true },
    kind: { type: String, enum: ['SEND', 'RESEND'], required: true },
    channel: { type: String, enum: Object.values(Invitation_1.DeliveryChannel) },
    /** the guests (SEND) or their invitations (RESEND) it was asked for */
    ids: { type: [mongoose_1.Schema.Types.ObjectId], required: true },
    status: { type: String, enum: ['RUNNING', 'DONE', 'FAILED'], default: 'RUNNING', required: true },
    message: { type: String },
    results: { type: [new mongoose_1.Schema({ inviteeId: mongoose_1.Schema.Types.ObjectId, invitationId: mongoose_1.Schema.Types.ObjectId, status: String, failureReason: String, emailStatus: String, whatsappStatus: String }, { _id: false })], default: [] },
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
exports.InvitationJob = mongoose_1.default.model('InvitationJob', InvitationJobSchema);
