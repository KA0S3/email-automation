import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { microsoftConnection, sendGraph } from './graph.mjs';
import { openStore } from './store.mjs';
import { defaultTemplate, generatedFields, normalizeEmail, renderMail, scanCsv, templateFields, validateTemplate } from './contacts.mjs';
import { providerConnection, providerNames, providerSettings } from './providers.mjs';

const port = 4317;
const site = `http://localhost:${port}`;
const data = new URL('./data/', import.meta.url);
mkdirSync(data, { recursive: true, mode: 0o700 });
const store = openStore(new URL('./desk.sqlite', data));
const environmentProvider = {
  kind: 'graph',
  tenant: process.env.MICROSOFT_TENANT_ID,
  client: process.env.MICROSOFT_CLIENT_ID
};
let provider = store.preference('provider', environmentProvider);
const graphFor = config => microsoftConnection({ ...config, redirect: site + '/oauth/callback' });
let graph = graphFor(provider);
let connection;
let revision = 0;
let configuring = false;
const connected = () => !configuring && (provider.kind === 'graph' ? graph.connected : Boolean(connection));
const connectionState = () => ({
  provider, providerName: providerNames[provider.kind], configured: provider.kind === 'graph' ? graph.configured : Boolean(provider.from),
  connected: connected(), verified: provider.kind === 'graph' ? graph.connected : Boolean(connection?.verify), signInMessage
});
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/guide.js', ['guide.js', 'text/javascript']],
  ['/instrument.js', ['instrument.js', 'text/javascript']],
  ['/manrope.woff2', ['manrope.woff2', 'font/woff2']],
  ['/style.css', ['style.css', 'text/css']],
  ['/console.css', ['console.css', 'text/css']]
]);
let signInMessage = '';
let working = false;
let sendingTest = false;

async function deliveryForProvider() {
  if (provider.kind !== 'graph') return connection?.send;
  const access = await graph.token();
  return (email, mail) => sendGraph(access, email, mail);
}

const senderForProvider = () => ({ provider: providerNames[provider.kind], from: provider.from, name: provider.sender, replyTo: provider.replyTo });

async function tick() {
  if (working || !connected() || !store.ready()) return;
  working = true;
  try {
    const current = revision;
    let send;
    try {
      send = await deliveryForProvider();
    } catch (error) {
      if (current === revision) store.setPaused(true, error.message);
      return;
    }
    if (current !== revision || !connected()) return;
    const contact = store.claim(senderForProvider());
    if (!contact) return;
    const result = await send(contact.profile.email, contact.mail);
    store.finish(contact, result);
  } catch (error) {
    console.error('Queue stopped:', error.message);
    try { store.setPaused(true, 'A local error stopped the queue. Restart the app to recover any in-progress attempt.'); } catch {}
  } finally {
    working = false;
  }
}

function reply(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function bodyOf(req) {
  const blocks = [];
  for await (const chunk of req) blocks.push(chunk);
  return JSON.parse(Buffer.concat(blocks).toString('utf8'));
}

function csvFrom(body) {
  if (typeof body.csv !== 'string') throw new Error('Choose a CSV or TSV contact list.');
  return body.csv;
}

function titleFrom(body) {
  const title = String(body.title ?? '').trim();
  if (!title || title.length > 120) throw new Error('Enter a list name within 120 characters.');
  return title;
}

function testPreview(body) {
  if (typeof body.csv !== 'string' || !body.csv.trim()) throw new Error('Paste a CSV header and one contact row.');
  const { rows } = scanCsv(body.csv, () => undefined);
  if (rows.length !== 1) throw new Error('Include exactly one contact row below the header.');
  const [row] = rows;
  if (row.status === 'invalid') throw new Error(row.detail);
  const template = validateTemplate(body.template === undefined ? store.template() : body.template);
  return { email: row.contact.email, mail: renderMail(row.contact, template), warnings: row.detail };
}

async function sendTest(body) {
  const recipient = normalizeEmail(body.recipient);
  if (!recipient) throw new Error('Enter one valid test inbox address.');
  if (!connected()) throw new Error('Connect an email provider before sending a test.');
  if (sendingTest) throw new Error('A test email is already being sent.');
  const { mail } = testPreview(body);
  if (body.preview?.subject !== mail.subject || body.preview?.body !== mail.body || body.preview?.html !== mail.html) {
    throw new Error('Preview the current message before sending a test.');
  }
  const current = revision;
  const sender = senderForProvider();
  sendingTest = true;
  try {
    const send = await deliveryForProvider();
    if (current !== revision || !connected()) throw new Error('The email provider changed. Try again with the current connection.');
    const started = Date.now();
    const { status, detail } = await send(recipient, mail);
    try {
      store.recordTest({ recipient, mail, sender, started, status, detail });
    } catch (error) {
      console.error('Could not record test email:', error.message);
      return { recipient, status, detail, historyError: true };
    }
    return { recipient, status, detail };
  } finally {
    sendingTest = false;
  }
}

const commands = new Map([
  ['/api/inspect', body => store.inspect(csvFrom(body))],
  ['/api/scan', body => {
    const { rows, columns, mapping } = store.scan(csvFrom(body), body.mapping);
    const counts = { valid: 0, invalid: 0, duplicate: 0, known: 0 };
    const preview = rows.map(({ contact, ...row }) => {
      counts[row.status]++;
      return { ...row, contact: { name: contact.name.slice(0, 150), email: contact.email.slice(0, 254), company: contact.company.slice(0, 150) } };
    });
    return { rows: preview, counts, columns, mapping, sample: rows.find(row => row.status === 'valid')?.contact };
  }],
  ['/api/import', body => store.importCampaign(csvFrom(body), titleFrom(body), body.mapping)],
  ['/api/play', body => {
    if (body.confirmed !== true) throw new Error('Press Play to start sending.');
    if (!connected()) throw new Error('Connect an email provider before pressing Play.');
    return store.play(body.csv
      ? { csv: csvFrom(body), title: titleFrom(body), mapping: body.mapping, template: body.template }
      : { template: body.template });
  }],
  ['/api/edit-contact', body => store.editContact(Number(body.id), body.profile)],
  ['/api/apply-template', body => store.applyTemplate(Number(body.id), body.queued === true)],
  ['/api/apply-pending-template', () => store.applyPendingTemplate()],
  ['/api/template', body => store.saveTemplate(body)],
  ['/api/test-preview', testPreview],
  ['/api/test-send', sendTest],
  ['/api/template-preview', body => {
    const sample = {
      name: 'Lebo Mokoena', email: 'lebo@example.com', company: 'Example Engineering',
      public_source_url: 'https://example.com/contact', source_date: '2026-12-01',
      company_website: 'https://example.com', notes: 'Sample contact'
    };
    if (body.sample === 'company') sample.name = '';
    if (body.sample === 'minimal') Object.assign(sample, { name: '', company: '', public_source_url: '', source_date: '', company_website: '', notes: '' });
    if (body.sample === 'imported') Object.assign(sample, store.sample() ?? {});
    if (body.sample === 'uploaded') return renderMail(body.contact ?? {}, validateTemplate(body.template));
    return renderMail(sample, validateTemplate(body.template));
  }],
  ['/api/review', body => store.review(Number(body.id))],
  ['/api/approve', body => {
    if (body.approved !== true) throw new Error('Confirm campaign approval first.');
    store.approve(Number(body.id), body.approveRemaining === true);
  }],
  ['/api/schedule', body => store.schedule(body)],
  ['/api/queue', body => {
    if (body.paused === true) return store.setPaused(true, 'Paused by the operator.');
    if (body.paused !== false || !connected()) throw new Error('Connect an email provider before resuming the queue.');
    store.setPaused(false, 'Queue running within the sending window.');
  }],
  ['/api/outcome', body => store.record(body.email, body.outcome)],
  ['/api/resolve', body => {
    if (typeof body.accepted !== 'boolean') throw new Error('Choose the result of the delivery review.');
    store.resolve(Number(body.id), body.accepted);
  }],
  ['/api/connect', async body => {
    const config = providerSettings(body);
    const attempt = ++revision;
    configuring = true;
    store.setPaused(true, 'Queue paused while the email provider is being connected.');
    signInMessage = '';
    try {
      const next = config.kind === 'graph' ? null : providerConnection(config, body.secret);
      await next?.verify?.();
      if (attempt !== revision) throw new Error('A newer connection change superseded this one.');
      store.savePreference('provider', config);
      provider = config;
      graph.disconnect();
      graph = graphFor(config);
      connection = next;
      if (config.kind === 'graph') return { url: graph.start() };
      signInMessage = next.verify
        ? 'SMTP sign-in verified. Press Play when your list is ready.'
        : 'API key loaded for this session. The provider validates it when accepting the first message.';
    } finally {
      if (attempt === revision) configuring = false;
    }
  }],
  ['/api/disconnect', () => {
    revision++;
    configuring = false;
    graph.disconnect();
    connection = undefined;
    store.setPaused(true, 'Email provider disconnected.');
    signInMessage = '';
  }]
]);

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https:; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  if (req.headers.host !== `localhost:${port}`) return reply(res, 403, { error: 'Open the dashboard using its localhost address.' });

  try {
    const url = new URL(req.url, site);
    const path = url.pathname;
    if (req.method === 'GET' && path === '/contacts.example.csv') {
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="contacts.example.csv"' });
      return res.end(readFileSync(new URL('./contacts.example.csv', import.meta.url)));
    }
    if (req.method === 'GET' && assets.has(path)) {
      const [file, type] = assets.get(path);
      res.writeHead(200, { 'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type });
      return res.end(readFileSync(new URL(join('public', file).replaceAll('\\', '/'), import.meta.url)));
    }
    if (req.method === 'GET' && path === '/oauth/callback') {
      try {
        if (provider.kind !== 'graph') throw new Error('Choose Microsoft 365 to finish this sign-in.');
        const current = graph;
        await current.finish(url.searchParams);
        if (current !== graph) throw new Error('The email provider changed during sign-in.');
        signInMessage = 'Microsoft 365 connected. Resume the queue when ready.';
      } catch (error) {
        signInMessage = error.message;
      }
      res.writeHead(303, { Location: '/#provider' });
      return res.end();
    }
    if (req.headers['x-outreach-desk'] !== '1' || (req.headers.origin && req.headers.origin !== site)) {
      return reply(res, 403, { error: 'Open this action from the local dashboard.' });
    }
    if (req.method === 'GET' && path === '/api/state') {
      return reply(res, 200, { ...store.dashboard(), ...connectionState(), senderName: store.template().sender_name, messageTools: true, sendingTest });
    }
    if (req.method === 'GET' && path === '/api/activity') {
      const before = Number(url.searchParams.get('before'));
      const filter = url.searchParams.get('sent') === '1' ? 'sent' : url.searchParams.get('filter');
      return reply(res, 200, store.activity(Number.isSafeInteger(before) && before > 0 ? before : undefined, filter));
    }
    if (req.method === 'GET' && path === '/api/activity-message') {
      const id = Number(url.searchParams.get('id'));
      const message = Number.isSafeInteger(id) && id > 0 && store.activityMessage(id);
      return message ? reply(res, 200, message) : reply(res, 404, { error: 'This email is no longer in the activity history.' });
    }
    if (req.method === 'GET' && path === '/api/campaign') {
      const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset'), 10) || 0);
      const person = Number.parseInt(url.searchParams.get('contact'), 10);
      const campaign = store.campaign(Number(url.searchParams.get('id')), { offset, person, locate: url.searchParams.has('locate') });
      return campaign ? reply(res, 200, campaign) : reply(res, 404, { error: 'Campaign not found.' });
    }
    if (req.method === 'GET' && path === '/api/template') {
      return reply(res, 200, { current: store.template(), defaults: defaultTemplate, fields: templateFields, generated: generatedFields,
        custom: store.preference('columns', []), hasSample: Boolean(store.sample()) });
    }
    if (req.method === 'POST' && commands.has(path)) {
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
        return reply(res, 415, { error: 'Send application/json.' });
      }
      return reply(res, 200, await commands.get(path)(await bodyOf(req)) ?? { ok: true });
    }
    return reply(res, 404, { error: 'Route not found.' });
  } catch (error) {
    if (String(error.code).startsWith('ERR_SQLITE')) {
      console.error(error.message);
      return reply(res, 500, { error: 'Local database error.' });
    }
    return reply(res, error.status ?? 400, { error: error.message });
  }
});

server.on('error', error => {
  console.error(`Could not start ${site} (${error.code ?? error.message}).`);
  store.close();
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  store.recover();
  store.purge();
  setInterval(tick, 3000);
  setInterval(() => {
    try { store.purge(); } catch (error) { console.error('Retention cleanup:', error.message); }
  }, 3600000);
  console.log(`Outreach Desk is ready at ${site}`);
  if (process.platform === 'win32' && process.argv.includes('--open-dashboard')) {
    const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', `${site}/?restart=${Date.now()}#overview`],
      { windowsHide: true, stdio: 'ignore' });
    browser.on('error', () => console.log(`Open the dashboard at ${site}`));
    browser.unref();
  }
});
