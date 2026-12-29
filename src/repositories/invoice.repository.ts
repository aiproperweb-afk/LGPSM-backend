import type { ClientSession } from 'mongoose';
import { Invoice, IInvoice } from '../models/Invoice';

export const invoiceRepository = {
  async create(data: Partial<IInvoice>, session?: ClientSession): Promise<IInvoice> {
    return (await Invoice.create([data], { session }))[0];
  },

  async findById(id: string): Promise<IInvoice | null> {
    return await Invoice.findById(id).populate('paymentId').populate('eventId').populate('userId', 'fullName email');
  },

  async findByPaymentId(paymentId: string, session?: ClientSession): Promise<IInvoice | null> {
    return await Invoice.findOne({ paymentId }).session(session ?? null);
  }
};
