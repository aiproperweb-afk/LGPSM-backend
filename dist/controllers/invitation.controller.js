"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.invitationController = void 0;
const invitation_service_1 = require("../services/invitation.service");
const invitationJob_service_1 = require("../services/invitationJob.service");
const Invitation_1 = require("../models/Invitation");
const previewImage_1 = require("../utils/previewImage");
const query_1 = require("../utils/query");
// Per-guest outcome counts for a send or resend ("All" delivery skips guests with no usable contact)
const deliverySummary = (results) => ({
    sent: results.filter((r) => r.status === 'SENT').length,
    failed: results.filter((r) => r.status === 'FAILED').length,
    skipped: results.filter((r) => r.status === 'SKIPPED').length,
});
const paymentRequired = (req, res) => res.status(402).json({
    success: false, error: 'Payment Required', code: 'PAYMENT_REQUIRED',
    message: req.user?.role === 'ADMIN'
        ? 'The organizer has to pay for these WhatsApp invitations first. Nothing was sent.'
        : 'Please pay the bill for these WhatsApp invitations first. Nothing was sent.'
});
exports.invitationController = {
    async sendInvitations(req, res) {
        try {
            const eventId = req.params.eventId;
            const { inviteeIds, channel, channels } = req.body;
            const user = {
                userId: req.user?.userId,
                role: req.user?.role
            };
            let selectedChannel = channel;
            if (!selectedChannel && Array.isArray(channels)) {
                const hasEmail = channels.includes('EMAIL');
                const hasWhatsApp = channels.includes('WHATSAPP');
                if (hasEmail && hasWhatsApp) {
                    selectedChannel = Invitation_1.DeliveryChannel.BOTH;
                }
                else if (hasWhatsApp) {
                    selectedChannel = Invitation_1.DeliveryChannel.WHATSAPP;
                }
                else if (hasEmail) {
                    selectedChannel = Invitation_1.DeliveryChannel.EMAIL;
                }
            }
            if (req.body.payLater && user.role !== 'ADMIN')
                return res.status(403).json({ success: false, message: 'Only an administrator can choose Pay Later.' });
            if (req.body.background === true) {
                const job = await invitationJob_service_1.invitationJobService.start({ kind: 'SEND', eventId, user, ids: inviteeIds, channel: selectedChannel || Invitation_1.DeliveryChannel.EMAIL, payLater: req.body.payLater === true });
                return res.status(202).json({ success: true, message: 'Your invitations are being sent.', job });
            }
            const results = await invitation_service_1.invitationService.sendInvitations(eventId, user, inviteeIds, selectedChannel || Invitation_1.DeliveryChannel.EMAIL, { payLater: req.body.payLater === true });
            return res.status(200).json({ success: true, message: 'Invitations processed successfully', results, summary: deliverySummary(results) });
        }
        catch (error) {
            if (error.message === 'EVENT_NOT_FOUND')
                return res.status(404).json({ error: 'Not Found', message: 'Event not found or access denied' });
            if (error.message === 'PAYMENT_REQUIRED')
                return paymentRequired(req, res);
            if (error.message === 'PRINT_ONLY_EVENT')
                return res.status(409).json({ success: false, error: 'Conflict', code: 'PRINT_ONLY_EVENT', message: 'This event is set to print only, so its cards are downloaded, not sent. Use Download Invitee Cards.' });
            if (error.message === 'EVENT_CANCELLED')
                return res.status(409).json({ success: false, error: 'Conflict', code: 'EVENT_CANCELLED', message: 'This event has been cancelled. Invitations can no longer be sent.' });
            if (error.message === 'EVENT_ENDED')
                return res.status(409).json({ success: false, error: 'Conflict', code: 'EVENT_ENDED', message: 'This event is over, so invitations can no longer be sent.' });
            if (error.message === 'INVALID_INVITEES')
                return res.status(400).json({ error: 'Bad Request', message: 'One or more invitees do not belong to this event' });
            console.error('Request failed:', error?.message);
            return res.status(500).json({ error: 'Internal Server Error', message: 'Something went wrong. Please try again.' });
        }
    },
    async resendInvitations(req, res) {
        try {
            const eventId = req.params.eventId;
            const { invitationIds, channel } = req.body;
            const user = {
                userId: req.user?.userId,
                role: req.user?.role
            };
            if (req.body.payLater && user.role !== 'ADMIN')
                return res.status(403).json({ success: false, message: 'Only an administrator can choose Pay Later.' });
            if (req.body.background === true) {
                const job = await invitationJob_service_1.invitationJobService.start({ kind: 'RESEND', eventId, user, ids: invitationIds, channel, payLater: req.body.payLater === true });
                return res.status(202).json({ success: true, message: 'Your invitations are being sent again.', job });
            }
            const results = await invitation_service_1.invitationService.resendInvitations(eventId, user, invitationIds, channel, { payLater: req.body.payLater === true });
            // every chosen guest already has the invitation: nothing was sent and nothing was charged
            if (results.length > 0 && results.every((r) => r.status === 'SKIPPED' && r.failureReason === invitation_service_1.SKIPPED_ALREADY_INVITED)) {
                return res.status(409).json({ success: false, error: 'Conflict', code: 'ALREADY_INVITED', message: 'These guests have already been sent their invitation, so it was not sent again. Only guests whose sending failed can be sent again.', results, summary: deliverySummary(results) });
            }
            return res.status(200).json({ success: true, message: 'Invitations resent successfully', results, summary: deliverySummary(results) });
        }
        catch (error) {
            if (error.message === 'EVENT_NOT_FOUND')
                return res.status(404).json({ error: 'Not Found', message: 'Event not found or access denied' });
            if (error.message === 'PRINT_ONLY_EVENT')
                return res.status(409).json({ success: false, error: 'Conflict', code: 'PRINT_ONLY_EVENT', message: 'This event is set to print only, so its cards are downloaded, not sent. Use Download Invitee Cards.' });
            if (error.message === 'EVENT_CANCELLED')
                return res.status(409).json({ success: false, error: 'Conflict', code: 'EVENT_CANCELLED', message: 'This event has been cancelled. Invitations can no longer be sent.' });
            if (error.message === 'EVENT_ENDED')
                return res.status(409).json({ success: false, error: 'Conflict', code: 'EVENT_ENDED', message: 'This event is over, so invitations can no longer be sent.' });
            if (error.message === 'PAYMENT_REQUIRED')
                return paymentRequired(req, res);
            if (error.message === 'INVALID_INVITATIONS')
                return res.status(400).json({ error: 'Bad Request', message: 'One or more invitations do not belong to this event' });
            console.error('Request failed:', error?.message);
            return res.status(500).json({ error: 'Internal Server Error', message: 'Something went wrong. Please try again.' });
        }
    },
    async sendProgress(req, res) {
        try {
            const { userId, role } = req.user;
            const jobId = req.params.jobId;
            const job = await invitationJob_service_1.invitationJobService.progress(req.params.eventId, { userId, role }, jobId === 'current' ? undefined : jobId);
            if (!job && jobId !== 'current')
                return res.status(404).json({ success: false, message: 'This send was not found.' });
            return res.status(200).json({ success: true, job });
        }
        catch (error) {
            console.error('Request failed:', error?.message);
            return res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
        }
    },
    async getInvitations(req, res) {
        try {
            const eventId = req.params.eventId;
            const user = {
                userId: req.user?.userId,
                role: req.user?.role
            };
            const { page, limit } = (0, query_1.pageParams)(req.query, { limit: 20, max: 200 });
            const data = await invitation_service_1.invitationService.getInvitations(eventId, user, page, limit);
            return res.status(200).json(data);
        }
        catch (error) {
            if (error.message === 'EVENT_NOT_FOUND')
                return res.status(404).json({ error: 'Not Found', message: 'Event not found or access denied' });
            console.error('Request failed:', error?.message);
            return res.status(500).json({ error: 'Internal Server Error', message: 'Something went wrong. Please try again.' });
        }
    },
    async clearHistory(req, res) {
        try {
            const eventId = req.params.eventId;
            const user = {
                userId: req.user?.userId,
                role: req.user?.role
            };
            const data = await invitation_service_1.invitationService.clearHistory(eventId, user);
            return res.status(200).json({ success: true, data });
        }
        catch (error) {
            if (error.message === 'EVENT_NOT_FOUND')
                return res.status(404).json({ error: 'Not Found', message: 'Event not found or access denied' });
            console.error('Request failed:', error?.message);
            return res.status(500).json({ error: 'Internal Server Error', message: 'Something went wrong. Please try again.' });
        }
    },
    async previewInvitationCard(req, res) {
        try {
            const eventId = req.params.eventId;
            const inviteeId = typeof req.query.inviteeId === 'string' ? req.query.inviteeId : undefined;
            const user = {
                userId: req.user?.userId,
                role: req.user?.role
            };
            const { png: pngBuffer, qr } = await invitation_service_1.invitationService.previewInvitationCard(eventId, user, inviteeId);
            const shaped = await (0, previewImage_1.shapePreview)(pngBuffer, req.query);
            res.setHeader('Content-Type', shaped.contentType);
            // ISSUED: the QR is the guest's current check-in pass; SAMPLE: placeholder, not valid for check-in
            res.setHeader('X-Invitation-Qr', qr);
            // A sample card is asked for again each time (unchanged ones answer "not modified"), so an edited event never shows its old card;
            // a guest's own pass is never kept at all
            res.setHeader('Cache-Control', qr === 'SAMPLE' ? 'private, no-cache' : 'private, no-store');
            res.setHeader('Content-Disposition', `inline; filename="invitation-card-preview.${shaped.contentType === 'image/webp' ? 'webp' : 'png'}"`);
            return res.status(200).send(shaped.body);
        }
        catch (error) {
            if (error.message === 'EVENT_NOT_FOUND')
                return res.status(404).json({ error: 'Not Found', message: 'Event not found' });
            console.error('Request failed:', error?.message);
            return res.status(500).json({ error: 'Internal Server Error', message: 'Something went wrong. Please try again.' });
        }
    }
};
