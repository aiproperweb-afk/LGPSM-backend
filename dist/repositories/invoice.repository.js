"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.invoiceRepository = void 0;
const Invoice_1 = require("../models/Invoice");
exports.invoiceRepository = {
    async create(data, session) {
        return (await Invoice_1.Invoice.create([data], { session }))[0];
    },
    async findById(id) {
        return await Invoice_1.Invoice.findById(id).populate('paymentId').populate('eventId').populate('userId', 'fullName email');
    },
    async findByPaymentId(paymentId, session) {
        return await Invoice_1.Invoice.findOne({ paymentId }).session(session ?? null);
    }
};
