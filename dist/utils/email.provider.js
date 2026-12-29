"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendEmail = exports.publicApiUrl = void 0;
const nodemailer_1 = __importDefault(require("nodemailer"));
const providerCalls_1 = require("./providerCalls");
const publicUrl_1 = require("./publicUrl");
Object.defineProperty(exports, "publicApiUrl", { enumerable: true, get: function () { return publicUrl_1.publicApiUrl; } });
// "Name <address>" or a bare address, as accepted by SMTP_FROM
const parseSender = (from) => {
    const match = from.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
    return match ? { name: match[1].trim() || undefined, email: match[2].trim() } : { email: from.trim() };
};
// Hosts such as Render's free tier block outbound SMTP, so mail goes over HTTPS (Brevo's API) whenever BREVO_API_KEY is set
const sendViaBrevoApi = async (apiKey, to, subject, html, attachments) => {
    const sender = parseSender(process.env.BREVO_SENDER || process.env.SMTP_FROM || '');
    if (!sender.email) {
        console.error('Email Delivery Error: BREVO_SENDER (or SMTP_FROM) is not set.');
        throw new Error('PROVIDER_NOT_CONFIGURED');
    }
    // Brevo's API cannot embed an image by attachment: each `cid:` image becomes a link to its public address, and an image with no
    // public address is attached as a plain file only when the guest needs it (their card, their QR)
    let body = html;
    const files = [];
    for (const a of attachments ?? []) {
        if (a.cid && a.url) {
            body = body.split(`cid:${a.cid}`).join(a.url);
            // the guest's card and QR also go as a plain file, so a mail app that blocks remote images still gives them their pass
            if (!a.essential)
                continue;
        }
        if (a.cid && !a.essential)
            continue;
        const content = Buffer.isBuffer(a.content) ? a.content.toString('base64') : typeof a.content === 'string' ? Buffer.from(a.content, a.encoding === 'base64' ? 'base64' : 'utf8').toString('base64') : null;
        if (content && a.filename)
            files.push({ name: a.filename.includes('.') ? a.filename : `${a.filename}.png`, content });
    }
    // an image that could not be linked (and cannot be embedded) is dropped from the HTML, so the mail app never shows a broken-image box
    body = body.replace(/<img\b[^>]*\bsrc="cid:[^"]*"[^>]*>/gi, '');
    if (attachments?.some((a) => a.cid && !a.url) && !(0, publicUrl_1.publicApiUrl)()) {
        console.warn('Email: PUBLIC_API_URL is not set, so the images inside emails cannot be linked; the card and QR go as attachments only.');
    }
    try {
        const res = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ sender, to: [{ email: to }], subject, htmlContent: body, ...(files.length ? { attachment: files } : {}) }),
            signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) {
            // Brevo says why in a short JSON message (for example an unverified sender); the response never contains our key
            const detail = await res.json().then((j) => `${j?.code ?? ''} ${j?.message ?? ''}`.trim()).catch(() => '');
            if (res.status === 429 || res.status === 503)
                throw new providerCalls_1.ProviderBusy('FAILED_TO_SEND_EMAIL', (0, providerCalls_1.retryAfterMs)(res.headers?.get('retry-after')));
            console.error('Email Delivery Error: Brevo API responded with', res.status, detail);
            throw new Error('FAILED_TO_SEND_EMAIL');
        }
        return true;
    }
    catch (error) {
        if (error instanceof providerCalls_1.ProviderBusy || (error instanceof Error && error.message === 'FAILED_TO_SEND_EMAIL'))
            throw error;
        console.error('Email Delivery Error:', error instanceof Error ? error.message : 'Unknown error');
        throw new Error('FAILED_TO_SEND_EMAIL');
    }
};
// One set of mail connections, kept open and shared: opening and signing in to a new one for every email takes longer than the email itself,
// and mail servers refuse a sender that keeps doing it. Replaced only when the settings change.
let mailer;
/** `patient`: part of a large send, so it may wait when the mail service asks to slow down (see callProvider) */
const sendEmail = async (to, subject, html, attachments, options = {}) => {
    const brevoApiKey = process.env.BREVO_API_KEY;
    if (brevoApiKey) {
        return (0, providerCalls_1.callProvider)('brevo', () => sendViaBrevoApi(brevoApiKey, to, subject, html, attachments), options.patient);
    }
    const host = process.env.SMTP_HOST;
    const port = process.env.SMTP_PORT;
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    if (!host || !user || !pass) {
        // Explicit failure if not configured, rather than silent mock success
        console.error('Email Delivery Error: SMTP credentials are not fully configured in environment variables.');
        throw new Error('PROVIDER_NOT_CONFIGURED');
    }
    const settings = JSON.stringify([host, port, user, pass, process.env.SMTP_SECURE]);
    if (mailer?.settings !== settings) {
        mailer?.transporter.close?.();
        mailer = { settings, transporter: nodemailer_1.default.createTransport({
                pool: true,
                maxConnections: 5,
                maxMessages: 100,
                host,
                port: parseInt(port || '587', 10),
                // port 465 is TLS from the first byte (SMTPS); 587 and 25 start plain and upgrade (STARTTLS). SMTP_SECURE=true/false overrides.
                secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : parseInt(port || '587', 10) === 465,
                // Without these a blocked or unreachable SMTP host leaves the request hanging for minutes
                connectionTimeout: 10_000,
                greetingTimeout: 10_000,
                socketTimeout: 20_000,
                auth: { user, pass }
            }) };
    }
    const { transporter } = mailer;
    try {
        await (0, providerCalls_1.callProvider)('smtp', () => transporter.sendMail({
            from: process.env.SMTP_FROM || '"Event Management Platform" <noreply@events.local>',
            to,
            subject,
            html,
            attachments
        }).catch((e) => {
            // a 4xx answer is the mail server's "not now, try again": the message was not taken
            throw e?.responseCode >= 400 && e?.responseCode < 500 ? new providerCalls_1.ProviderBusy(e.message) : e;
        }), options.patient);
        // Do not log PII or full response unless in debug mode
        return true;
    }
    catch (error) {
        console.error('Email Delivery Error:', error instanceof Error ? error.message : 'Unknown error');
        throw new Error('FAILED_TO_SEND_EMAIL');
    }
};
exports.sendEmail = sendEmail;
