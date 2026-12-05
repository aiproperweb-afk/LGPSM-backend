import { Request, Response, NextFunction } from 'express';
import { platformSettingsService } from '../services/platformSettings.service';
import { alertService } from '../services/alert.service';
import { RATE_KEYS } from '../services/channelPricing';

export const platformSettingsController = {
  async getEventFeatures(_req: Request, res: Response, next: NextFunction) {
    try {
      res.status(200).json({ success: true, data: await platformSettingsService.getEventFeatures() });
    } catch (error) {
      next(error);
    }
  },

  async updateEventFeatures(req: Request, res: Response, next: NextFunction) {
    try {
      res.status(200).json({ success: true, data: await platformSettingsService.updateEventFeatures(req.body) });
    } catch (error) {
      next(error);
    }
  },

  async getNotificationPreferences(_req: Request, res: Response, next: NextFunction) {
    try {
      res.status(200).json({ success: true, data: await platformSettingsService.getNotificationPreferences() });
    } catch (error) {
      next(error);
    }
  },

  async updateNotificationPreferences(req: Request, res: Response, next: NextFunction) {
    try {
      res.status(200).json({ success: true, data: await platformSettingsService.updateNotificationPreferences(req.body) });
    } catch (error) {
      next(error);
    }
  },

  async getPushPreferences(_req: Request, res: Response, next: NextFunction) {
    try {
      res.status(200).json({ success: true, data: await platformSettingsService.getPushPreferences() });
    } catch (error) {
      next(error);
    }
  },

  async updatePushPreferences(req: Request, res: Response, next: NextFunction) {
    try {
      res.status(200).json({ success: true, data: await platformSettingsService.updatePushPreferences(req.body) });
    } catch (error) {
      next(error);
    }
  },

  async getPricing(_req: Request, res: Response, next: NextFunction) {
    try {
      res.status(200).json({ success: true, data: await platformSettingsService.getPricing() });
    } catch (error) {
      next(error);
    }
  },

  async updateGst(req: Request, res: Response, next: NextFunction) {
    try {
      const before = await platformSettingsService.gstPercent();
      const data = await platformSettingsService.updateGst((req as any).user.userId, req.body.gstPercent);
      if (before !== data.gstPercent) {
        await alertService.notifyAdmins('changeInPrice', {
          type: 'BILLING',
          title: 'GST changed',
          message: `GST on invitation bills changed from ${before}% to ${data.gstPercent}%. It applies to bills made from now on.`
        });
      }
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async updatePricing(req: Request, res: Response, next: NextFunction) {
    try {
      const actorId = (req as any).user.userId;
      const before = (await platformSettingsService.getPricing()).channelRates;
      const data = req.body.channelRates
        ? await platformSettingsService.updateChannelRates(actorId, req.body.channelRates)
        : await platformSettingsService.updateRate(actorId, req.body.ratePerInvitee);
      const now = data.channelRates;
      if (RATE_KEYS.some((k) => before[k] !== now[k])) {
        await alertService.notifyAdmins('changeInPrice', {
          type: 'BILLING',
          title: 'Prices per guest changed',
          message: `Per guest, before GST (${data.currency}): Email ${now.email}, WhatsApp ${now.whatsapp}, Email + WhatsApp ${now.all}, printed card ${now.card}. They apply to new events and to events with nothing sent yet.`
        });
      }
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
};
