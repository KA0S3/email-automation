import nodemailer from 'nodemailer';
import { normalizeEmail } from './contacts.mjs';

export const providerNames = {
  graph: 'Microsoft 365', gmail: 'Gmail / Google Workspace', icloud: 'iCloud Mail',
  smtp: 'Custom SMTP', resend: 'Resend', sendgrid: 'Twilio SendGrid'
};
const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function providerSettings(input) {
  const kind = input?.kind;
  if (!Object.hasOwn(providerNames, kind)) throw new Error('Choose an email provider.');
  if (kind === 'graph') {
    const tenant = String(input.tenant ?? '').trim();
    const client = String(input.client ?? '').trim();
    if (!guid.test(tenant) || !guid.test(client)) throw new Error('Enter the Directory (tenant) ID and Application (client) ID from Entra.');
    return { kind, tenant, client };
  }
  const from = normalizeEmail(input.from);
  const replyTo = normalizeEmail(input.replyTo || input.from);
  if (!from || !replyTo) throw new Error('Enter a valid From and Reply-To email address.');
  const sender = String(input.sender ?? '').replace(/[\r\n]/g, ' ').trim().slice(0, 120);
  if (['resend', 'sendgrid'].includes(kind)) return { kind, from, replyTo, sender };
  const presets = { gmail: 'smtp.gmail.com', icloud: 'smtp.mail.me.com' };
  const host = String(presets[kind] || input.host || '').trim();
  const secure = kind === 'gmail' || input.security === 'tls';
  const port = kind === 'gmail' ? 465 : kind === 'icloud' ? 587 : Number(input.port);
  const user = String(input.user || from).trim();
  if (!/^[a-z0-9.-]+$/i.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 ||
    !user || user.length > 254 || /[\r\n]/.test(user)) throw new Error('Enter an SMTP hostname, port, and username.');
  return { kind, from, replyTo, sender, host, port, user, security: secure && kind !== 'icloud' ? 'tls' : 'starttls' };
}

const failed = (detail, pause = false) => ({ status: 'failed', detail, pause });
const uncertain = detail => ({ status: 'needs_review', detail: detail + ' Check provider logs. No retry was scheduled.' });

function smtpError(error) {
  const code = Number(error.responseCode);
  if (code >= 400 && code < 600) return failed(`SMTP rejected the request (${code}).`, code < 500 || [530, 535, 538].includes(code));
  if (['EAUTH', 'ETLS', 'EDNS'].includes(error.code)) return failed(`SMTP connection failed (${error.code}).`, true);
  return uncertain('SMTP disconnected before confirming acceptance.');
}

function apiPayload(config, email, mail) {
  const { html } = mail;
  if (config.kind === 'resend') {
    return {
      url: 'https://api.resend.com/emails',
      payload: { from: config.sender ? `${config.sender.replace(/[<>,"]/g, '')} <${config.from}>` : config.from,
        to: [email], reply_to: config.replyTo, subject: mail.subject, text: mail.body, html }
    };
  }
  return {
    url: 'https://api.sendgrid.com/v3/mail/send',
    payload: {
      from: { email: config.from, ...(config.sender && { name: config.sender }) },
      reply_to: { email: config.replyTo }, subject: mail.subject,
      personalizations: [{ to: [{ email }] }],
      content: [{ type: 'text/plain', value: mail.body }, ...(html ? [{ type: 'text/html', value: html }] : [])],
      tracking_settings: { click_tracking: { enable: false, enable_text: false }, open_tracking: { enable: false } }
    }
  };
}

async function apiSend(config, secret, email, mail, fetcher) {
  const { url, payload } = apiPayload(config, email, mail);
  const name = providerNames[config.kind];
  try {
    const response = await fetcher(url, {
      method: 'POST', headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(30000), redirect: 'error'
    });
    await response.body?.cancel().catch(() => {});
    if (response.ok) return { status: 'sent', detail: `Accepted by ${name} (HTTP ${response.status}).` };
    const detail = `${name} returned HTTP ${response.status}.`;
    if (response.status === 429) {
      const value = response.headers.get('retry-after') ?? '';
      const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
      return { ...failed(detail, true), hold: Date.now() + (delay > 0 ? delay : 60000) };
    }
    if ([400, 401, 403, 404, 413, 422].includes(response.status)) return failed(detail, [401, 403].includes(response.status));
    return uncertain(detail);
  } catch {
    return uncertain(`${name} disconnected before confirming acceptance.`);
  }
}

export function providerConnection(config, secret, { fetcher = fetch, createTransport = nodemailer.createTransport } = {}) {
  if (typeof secret !== 'string' || !secret.trim() || secret.length > 2048 || /[\r\n]/.test(secret)) throw new Error('Enter the provider credential.');
  if (['resend', 'sendgrid'].includes(config.kind)) {
    return { send: (email, mail) => apiSend(config, secret.trim(), email, mail, fetcher) };
  }
  const secure = config.security === 'tls';
  const transport = createTransport({
    host: config.host, port: config.port, secure, requireTLS: !secure,
    auth: { user: config.user, pass: ['gmail', 'icloud'].includes(config.kind) ? secret.replaceAll(' ', '') : secret },
    connectionTimeout: 12000, greetingTimeout: 12000, socketTimeout: 30000,
    tls: { minVersion: 'TLSv1.2' },
    disableFileAccess: true, disableUrlAccess: true
  });
  return {
    async verify() {
      try { await transport.verify(); }
      catch (error) { throw new Error('SMTP sign-in could not be verified. Check hostname, TLS, username, and credential' +
        (error.responseCode ? ` (SMTP ${Number(error.responseCode)}).` : '.')); }
    },
    async send(email, mail) {
      try {
        const response = await transport.sendMail({
          from: { address: config.from, name: config.sender }, replyTo: config.replyTo, to: email,
          subject: mail.subject, text: mail.body, html: mail.html
        });
        return response.accepted?.length
          ? { status: 'sent', detail: 'Accepted by the SMTP server.' }
          : failed('SMTP did not accept the recipient.');
      } catch (error) {
        return smtpError(error);
      }
    }
  };
}
