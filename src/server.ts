import dns from 'dns';
import http from 'http';
import mongoose from 'mongoose';
import app from './app';
import connectDatabase from './config/database';
import { env } from './config/env';
import { passNoticeService } from './services/passNotice.service';
import { cancellationNoticeService } from './services/cancellationNotice.service';
import { invitationCardService } from './services/invitationCard.service';
import { invitationJobService } from './services/invitationJob.service';
import { paymentReminderService } from './services/paymentReminder.service';
import { Page } from './models/Page';
import { cmsPageService } from './services/cmsPage.service';
import cmsPageSeed from './validators/cms-pages.v1.json';
import { recoverOnStartup } from './services/stitch/templateGeneration.service';

// Render containers have no outbound IPv6 route. Node's default DNS ordering can still return an
// IPv6 address first for dual-stack hosts (smtp.gmail.com, some third-party APIs), which then
// fails with ENETUNREACH. Prefer IPv4 results process-wide so every outbound connection benefits,
// not just SMTP.
dns.setDefaultResultOrder('ipv4first');

const NOTICE_SWEEP_MS = 60 * 1000;
const SHUTDOWN_GRACE_MS = 25 * 1000;
let server: http.Server | undefined;
let noticeTimer: NodeJS.Timeout | undefined;
let sweeping = false;

function sweepNotices() {
  if (sweeping) return;
  sweeping = true;
  Promise.allSettled([passNoticeService.resumeAll(), cancellationNoticeService.resumeAll(), paymentReminderService.sweep(), invitationJobService.resumeAll()])
    .then((results) => results.forEach((r) => { if (r.status === 'rejected') console.error('Notice sweep failed:', r.reason?.message); }))
    .finally(() => { sweeping = false; });
}

// The host sends SIGTERM on every deploy: stop taking new requests and let the ones in flight (a check-in, a send) finish.
let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received: finishing requests in flight`);
  if (noticeTimer) clearInterval(noticeTimer);
  const force = setTimeout(() => process.exit(1), SHUTDOWN_GRACE_MS);
  force.unref();
  const closeDatabase = () => mongoose.disconnect().catch(() => undefined).finally(() => process.exit(0));
  // a large send stops after the guests it is busy with; another server (or this one, back again) carries on with the rest
  const requestsDone = new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); });
  void Promise.allSettled([requestsDone, invitationJobService.pause()]).then(closeDatabase);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// One forgotten rejection in background work must not take down every event's check-in. It is logged; request-scoped errors have their own handler.
process.on('unhandledRejection', (reason: any) => console.error('Unhandled rejection:', reason?.message || reason));

async function startServer() {
  try {
    await connectDatabase();
    try {
      await Page.createIndexes();
      const pages = await cmsPageService.seedPages(cmsPageSeed);
      for (const page of pages) {
        if (page.inserted) console.log(`Seeded CMS page: ${page.slug}`);
      }
    } catch (error) {
      // A CMS initialization error should leave the existing event API available.
      console.error('CMS initialization failed:', error instanceof Error ? error.message : error);
    }
    // generation jobs a restart interrupted are failed (not left "running"), and queued ones resume
    await recoverOnStartup().catch((e) => console.error('Template generation recovery failed:', e?.message));

    // cancellation notices that were still waiting when the process stopped are sent now (they are stored, not held in memory)
    await cancellationNoticeService.enqueueMissingAfterRestart().catch((e) => console.error('Cancellation notice recovery failed:', e?.message));
    sweepNotices();
    // A dispatch cut short (provider or database outage, a crash on another instance) is picked up without waiting for a restart. Each
    // channel is claimed atomically, so several instances sweeping at once cannot send a message twice.
    noticeTimer = setInterval(sweepNotices, NOTICE_SWEEP_MS);
    noticeTimer.unref();

    // Connections opened to hold on to the server rather than to use it: a request must arrive in full within these times (how long the
    // answer takes is not limited here, so a large download is not cut off), and an idle connection is closed.
    server = http.createServer({
      headersTimeout: 20_000,
      requestTimeout: 120_000,
      connectionsCheckingInterval: 5_000,
      keepAliveTimeout: 65_000, // longer than the proxy in front keeps its own, so it never writes to a connection just closed
    }, app);
    server.listen(env.PORT, () => {
      console.log(`Server is running on port ${env.PORT}`);
      console.log(`Environment: ${env.NODE_ENV}`);
      // the first card has to find its fonts and artwork: done now, so that no guest waits for it
      invitationCardService.warmUp().catch((e) => console.error('Cards could not be prepared:', e?.message));
    });
  } catch (error: any) {
    console.error(`MongoDB connection failed: ${error.message}`);
    process.exit(1);
  }
}

startServer();
