import { guide, providers } from './guide.js';
import { animateInstrument } from './instrument.js';

const $ = selector => document.querySelector(selector);
const tz = 'Africa/Johannesburg';
const clock = new Intl.DateTimeFormat('en-ZA', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' });
const deskTime = new Intl.DateTimeFormat('en-ZA', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const formatDate = value => value ? esc(clock.format(value)) : '—';
const titleCase = value => value.slice(0, 1).toUpperCase() + value.slice(1).replaceAll('_', ' ');
const labels = {
  valid: 'Eligible', invalid: 'Needs a valid row', duplicate: 'Duplicate', known: 'Already recorded',
  sent: 'Accepted by provider', needs_review: 'Needs review', suppressed: 'Do not contact',
  refused: 'No thanks', unsubscribed: 'Unsubscribed', subscribed: 'Subscribed', replied: 'Reply received',
  test_sent: 'Test accepted', test_failed: 'Test failed', test_needs_review: 'Test needs review'
};
const fields = {
  email: 'Email address', name: 'Contact name', company: 'Company', public_source_url: 'Source URL',
  source_date: 'Source date', company_website: 'Company website', notes: 'Notes'
};
const weekdays = [['Mon', 'Monday'], ['Tue', 'Tuesday'], ['Wed', 'Wednesday'], ['Thu', 'Thursday'],
  ['Fri', 'Friday'], ['Sat', 'Saturday'], ['Sun', 'Sunday']];
const pages = {
  overview: ['Queue monitor', 'Watch the queue and pause or resume sending.'],
  import: ['Import contacts', 'Bring in a contact list and check exactly which rows can be used.'],
  template: ['Email template', 'Write the invitation, insert fields, and preview what missing information looks like.'],
  test: ['Test email', 'Preview a personalized email and send a copy to an inbox you can check.'],
  review: ['Lists and review', 'Check the messages and queue only the eligible addresses. Each address gets one attempt.'],
  schedule: ['Sending schedule', 'Control when invitations go out and how far apart they are.'],
  provider: ['Email providers', 'Connect the mailbox or email service that will send your invitations.'],
  activity: ['Activity and replies', 'See what happened and record a reply or an address you already contacted.'],
  setup: ['Set up one-time sending', 'Connect your email, load a template, set your pace, and bring in a contact list.'],
  guide: ['How Outreach Control works', 'Find instructions for each part of the workspace.']
};
const badge = value => `<span class="badge ${esc(value)}">${esc(labels[value] || titleCase(value))}</span>`;
const empty = value => `<p class="empty">${esc(value)}</p>`;
const action = (label, href, primary = false) => `<a class="button${primary ? ' primary' : ''}" href="#${href}">${label}</a>`;
const pageTitle = (title, text, extra = '') => `<header class="page-title"><div><h1>${esc(title)}</h1><p>${esc(text)}</p></div>${extra}</header>`;
let state;
let route = 'overview';
let revision = 0;
let refreshing = false;
let activeCampaign;
let campaignRequest = 0;
let activity = { rows: [], older: null };
let logPages = [null];
let logRequest = 0;
let activityFilter = 'all';
let replyFeedKey;
let lastSync = 0;
const templateKeys = ['sender_name', 'sender_address', 'sender_location', 'sender_website', 'subject', 'body', 'heading',
  'logo_url', 'logo_alt', 'second_image_url', 'second_image_alt'];
let activityDetailRequest = 0;
let loadingActivity = false;
let templateData;
let templateEdits;
let templateSample = 'full';
let templateTarget = 'body';
let previewTimer;
let previewVersion = 0;
const testDraft = { csv: '', recipient: '', preview: null, version: 0, sending: false };
let selectedProvider;
let scanVersion = 0;
let wizardActive = false;
let playBusy = false;
let routeNotice = '';
let redirectedContactFile;
let dialogOpener;
let pressedBackdrop = false;
let scheduleEdits;
let hubFeedKey = '';
let upload = { csv: '', title: '', file: '', mapping: {}, columns: [], rows: [], counts: {}, status: 'all', page: 0 };

async function api(path, body) {
  const response = await fetch('/api/' + path, {
    headers: { 'X-Outreach-Desk': '1', 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The request failed.');
  return result;
}

function showNotice(message = '', error = false) {
  const drawerOpen = $('#workbench').open;
  for (const notice of [$('#notice'), $('#drawer-notice')]) {
    const visible = message && (notice.id === 'drawer-notice') === drawerOpen;
    notice.textContent = visible ? message : '';
    notice.hidden = !visible;
    notice.classList.toggle('error', error);
  }
}

function table(headers, rows, emptyText) {
  if (!rows.length) return empty(emptyText);
  return `<div class="table-wrap"><table><thead><tr>${headers.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function steps(key) {
  return `<details class="inline-help"><summary>${guide[key][0]}</summary><p>${guide[key][1]}</p></details>`;
}

function field(label, name, value = '', options = {}) {
  const { type = 'text', required = false, extra = '', note = '' } = options;
  return `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${required ? 'required' : ''} ${extra}>${note ? `<small>${note}</small>` : ''}</label>`;
}

function queueState() {
  if (state.metrics.sending) return 'sending';
  if (!state.connected) return 'disconnected';
  if (state.settings.paused) return 'paused';
  if (state.metrics.queued && state.settings.hold_until > Date.now()) return 'holding';
  if (state.metrics.queued) return 'running';
  return 'ready';
}

const queueLabels = {
  sending: 'Sending invitation', disconnected: 'Provider disconnected', paused: 'Queue paused',
  holding: 'Provider cooldown', running: 'Following schedule', ready: 'Ready · queue empty'
};
function liveUI() {
  const mode = queueState();
  document.body.dataset.queue = mode;
  $('#console-clock').textContent = deskTime.format(Date.now());
  $('#drawer-count').textContent = `${state.metrics.queued} queued`;
  const next = queueLabels[mode];
  const runs = state.connected && !state.settings.paused && Boolean(state.metrics.queued || state.metrics.sending);
  document.querySelectorAll('#queue-badge, #drawer-queue-badge').forEach(status => {
    if (status.textContent !== next) status.textContent = next;
    status.className = 'badge ' + mode;
  });
  document.querySelectorAll('#toggle, #drawer-toggle').forEach(button => {
    button.textContent = runs ? 'Pause' : 'Play';
    button.title = runs ? 'Pause new attempts' : 'Start or resume one-time scheduled sending';
    button.disabled = playBusy;
  });
  $('#workspace-name').textContent = state.senderName || '';
  if (route === 'test') updateTestControls();
  const orb = $('#orb');
  if (!orb) return;
  orb.dataset.queue = mode;
  $('#orb-state').textContent = next;
  for (const el of $('#hub').querySelectorAll('[data-metric]')) el.textContent = state.metrics[el.dataset.metric] ?? 0;
  $('#monitor-pace').textContent = `Every ${state.settings.interval} min`;
  $('#monitor-cadence').textContent = `${state.settings.start}–${state.settings.end} Johannesburg time`;
  $('#monitor-provider').textContent = state.connected ? state.providerName : 'Connect a provider';
  $('#monitor-template').textContent = state.senderName || 'Template needed';
  const message = $('#monitor-message');
  message.textContent = mode === 'holding'
    ? `Provider requested a cooldown until ${clock.format(state.settings.hold_until)}.`
    : state.settings.message || (state.connected ? '' : 'Connect a sender to enable scheduled delivery.');
  message.hidden = !message.textContent;
  const list = state.currentList ?? state.campaigns[0];
  const progress = $('#list-progress');
  progress.hidden = !list;
  const current = list?.approved ? list.total - list.waiting : 0;
  progress.max = list?.total || 1;
  progress.value = current;
  $('#hub-list-name').textContent = list?.title ?? 'No contact list loaded';
  $('#hub-list-status').textContent = !list ? 'Upload a CSV or TSV to check which addresses are eligible.'
    : list.approved ? `${current} of ${list.total} processed · ${list.accepted ?? 0} accepted`
    : `${list.total} contacts saved · press Play when ready`;
  $('#hub-list-link').textContent = list ? 'View lists' : 'Load contacts';
  $('#hub-list-link').href = list ? '#review' : '#import';
  $('#hub-list-link').hidden = !list;
  const recent = state.recent ?? [];
  const key = recent.map(item => item.id).join(',');
  if (hubFeedKey !== key) {
    hubFeedKey = key;
    $('#hub-feed').innerHTML = recent.length ? `<ol class="signal-feed">${recent.map(item =>
      `<li class="${esc(item.status)}"><div><strong>${esc(labels[item.status] || titleCase(item.status))}</strong>
      <time datetime="${new Date(item.time).toISOString()}">${formatDate(item.time)}</time></div><p>${esc(item.title || item.detail)}</p></li>`).join('')}</ol>`
      : '<p class="muted">Sending, setup changes, and recorded replies appear here.</p>';
  }
  const replies = state.replies ?? [];
  const repliesKey = replies.map(item => item.id).join(',');
  if (replyFeedKey !== repliesKey) {
    replyFeedKey = repliesKey;
    $('#hub-replies').innerHTML = replies.length ? `<ol class="signal-feed">${replies.map(item => `
      <li class="${esc(item.status)}"><div><strong>${esc(labels[item.status])}</strong>
      <time datetime="${new Date(item.time).toISOString()}">${formatDate(item.time)}</time></div>
      <p>${esc(item.email || 'Contact #' + item.contact)}</p></li>`).join('')}</ol>`
      : '<p class="muted">Recorded replies will appear here.</p>';
  }
  updateMonitorClock();
}

function updateMonitorClock() {
  const heartbeat = $('#monitor-heartbeat');
  if (!heartbeat || !state) return;
  const live = lastSync > 0 && Date.now() - lastSync < 8500;
  document.body.dataset.server = live ? 'live' : 'offline';
  heartbeat.textContent = live ? 'Server live' : 'Server offline';
  $('#monitor-checked').textContent = lastSync ? 'Last checked ' + deskTime.format(lastSync) + ' SAST' : 'Waiting for the server';
  $('#toggle').disabled = !live || playBusy;
  $('#drawer-toggle').disabled = !live || playBusy;
  if (!live) {
    $('#orb').dataset.queue = 'paused';
    for (const selector of ['#orb-state', '#queue-badge', '#drawer-queue-badge']) {
      $(selector).textContent = 'Server offline';
    }
    $('#queue-badge').className = $('#drawer-queue-badge').className = 'badge paused';
  }
  const next = $('#monitor-next');
  const detail = $('#monitor-next-detail');
  if (!live || !state.connected || state.settings.paused || state.metrics.sending || !state.metrics.queued) {
    next.textContent = !live ? 'Offline' : state.metrics.sending ? 'Sending now' : !state.connected ? 'Disconnected'
      : state.settings.paused ? 'Paused' : 'Queue empty';
    detail.textContent = !live ? 'Check that the launcher is running.' : state.metrics.sending ? 'Waiting for the provider'
      : !state.connected ? 'Connect an email provider' : state.settings.paused ? 'Press Play to resume' : 'Load an eligible contact list';
    return;
  }
  const remaining = Math.max(0, Math.ceil((state.nextAttempt - state.timestamp - (Date.now() - lastSync)) / 1000));
  const hours = Math.floor(remaining / 3600);
  const minutes = Math.floor(remaining / 60) % 60;
  const seconds = remaining % 60;
  next.textContent = !remaining ? 'Eligible now' : hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h ${minutes}m`
    : `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  detail.textContent = state.nextAttempt ? clock.format(state.nextAttempt) + ' SAST' : 'Waiting for the schedule';
}

function overview() {
  return pageTitle('Outreach monitor', 'Track your sending queue, email activity and replies.', action('Load contacts', 'import', true)) +
    `<div class="hub-grid">
      <section class="transmission" aria-label="Live queue">
        <div class="transmission-stage" id="orb">
          <div class="transmission-label">
            <p class="orb-status"><span class="status-light"></span><span id="orb-state"></span></p>
            <div class="queue-readout"><span data-metric="queued">0</span><span>Queued addresses</span></div>
            <div class="next-attempt"><span>Next email attempt</span><strong id="monitor-next">—</strong><small id="monitor-next-detail"></small></div>
            <p id="monitor-message" class="muted" hidden></p>
          </div>
          <div class="monitor-health"><span id="monitor-heartbeat">Connecting</span><small id="monitor-checked"></small></div>
          <canvas id="transmission-sphere" aria-hidden="true"></canvas>
        </div>
        <dl class="signal-metrics">${[['sent_today', 'Sent today', 'sent'], ['sent', 'Sent total', 'sent'],
          ['replies', 'Replies recorded', 'replies'], ['refused', 'Declined', 'declined'], ['needs_review', 'Needs review'], ['failed', 'Failed']]
          .map(([name, label, filter]) => `<div class="metric-${name}"><dt>${filter ? `<a href="#activity/${filter}">${label}</a>` : label}</dt><dd data-metric="${name}">0</dd></div>`).join('')}</dl>
      </section>
      <section class="module-stack" aria-labelledby="tools-title">
        <div class="section-header"><h2 id="tools-title">Sending controls</h2><a href="#setup">Setup</a></div>
        <a class="hub-module provider-module" href="#provider"><span class="module-icon" aria-hidden="true">↗</span>
          <span><strong>Email provider</strong><small id="monitor-provider"></small></span><span aria-hidden="true" class="module-open">＋</span></a>
        <a class="hub-module schedule-module" href="#schedule"><span class="module-icon" aria-hidden="true">◷</span>
          <span><strong id="monitor-pace">Sending schedule</strong><small id="monitor-cadence"></small></span><span aria-hidden="true" class="module-open">＋</span></a>
        <a class="hub-module template-module" href="#template"><span class="module-icon" aria-hidden="true">◇</span>
          <span><strong>Email template</strong><small id="monitor-template"></small></span><span aria-hidden="true" class="module-open">＋</span></a>
        <div class="hub-list">
          <div class="section-header"><h2>Latest list</h2><a id="hub-list-link" href="#import">Load contacts</a></div>
          <strong id="hub-list-name"></strong><p id="hub-list-status" class="muted"></p>
          <progress id="list-progress" aria-label="Addresses processed" value="0" max="1" hidden></progress>
        </div>
      </section>
      <section class="hub-activity" aria-labelledby="recent-title">
        <div class="section-header"><h2 id="recent-title">Recent activity</h2><a href="#activity">Open activity</a></div>
        <div id="hub-feed"><p class="muted">Sending, setup changes, and recorded replies appear here.</p></div>
      </section>
      <section class="hub-activity hub-replies-panel" aria-labelledby="replies-title">
        <div class="section-header"><h2 id="replies-title">Recent replies</h2><a href="#activity/declined">View declines</a></div>
        <div id="hub-replies"></div>
        <p class="muted">Record inbox replies in <a href="#activity/replies">Activity</a>. Reply history covers the last 90 days.</p>
      </section>
    </div>`;
}

function mountHub() {
  if ($('#orb')) return;
  $('#hub').innerHTML = overview();
  animateInstrument($('#transmission-sphere'));
}

function mappingControls() {
  const options = (selected, required) => `<option value="-1">${required ? 'Choose a column' : 'Leave unmapped'}</option>` +
    upload.columns.map(({ index, name }) => `<option value="${index}" ${selected === index ? 'selected' : ''}>${esc(name)}</option>`).join('');
  return `<fieldset class="mapping"><legend>Match your columns</legend>
    <p class="muted">Only email is required. Extra columns can be inserted into the template.</p>
    <div class="fields">${Object.entries(fields).map(([key, label]) =>
      `<label>${label}${key === 'email' ? ' (required)' : ''}<select data-map="${key}">${options(upload.mapping[key], key === 'email')}</select></label>`).join('')}</div></fieldset>`;
}

function uploadRows() {
  if (!upload.rows.length) return '';
  const rows = upload.status === 'all' ? upload.rows : upload.rows.filter(row => row.status === upload.status);
  const pageSize = 30;
  const start = upload.page * pageSize;
  const caption = rows.length ? `${start + 1}–${Math.min(start + pageSize, rows.length)} of ${rows.length}` : '0 rows';
  return `<div class="section-header"><h2>Import preview</h2><span class="muted">${caption}</span></div>
    <div class="play-summary">
      <div><h3>${upload.counts.valid} eligible · ${upload.rows.length - upload.counts.valid} skipped</h3>
      <p>${!state.connected ? 'Connect an email provider before sending. You can save this list for later.' : 'Play starts this list at your saved pace. Skipped addresses will receive nothing.'}</p></div>
      <button type="submit" name="intent" value="play" class="primary" ${upload.counts.valid && upload.mapping.email >= 0 ? '' : 'disabled'}>▶ Play ${upload.counts.valid} eligible</button>
    </div>
    <div class="filters" aria-label="Filter rows">${[['all', 'All', upload.rows.length], ['valid', 'Eligible', upload.counts.valid],
      ['invalid', 'Invalid', upload.counts.invalid], ['duplicate', 'Duplicates', upload.counts.duplicate], ['known', 'On record', upload.counts.known]]
      .map(([key, name, count]) => `<button type="button" data-filter="${key}" aria-pressed="${upload.status === key}">${name} <span>${count}</span></button>`).join('')}</div>
    ${table(['Row', 'Contact', 'Email', 'Status', 'Details'], rows.slice(start, start + pageSize).map(({ line, status, contact, detail }) => [
      line, esc(contact.name || contact.company || '—'), esc(contact.email || '—'), badge(status), esc(detail || '—')
    ]), 'No rows match this filter.')}
    <div class="section-footer">
      <div class="actions">
        <button type="button" data-upload-page="-1" ${start ? '' : 'disabled'}>Previous</button>
        <button type="button" data-upload-page="1" ${start + pageSize < rows.length ? '' : 'disabled'}>Next</button>
      </div>
      <button type="submit" name="intent" value="save" ${upload.counts.valid && upload.mapping.email >= 0 ? '' : 'disabled'}>Save list for later</button>
    </div>`;
}

function importPage() {
  return pageTitle(...pages.import, '<a class="button" href="/contacts.example.csv" download>Download example CSV</a>') +
    `<div class="stack">${steps('import')}<form class="stack" id="import-form">
      <label class="drop-zone" id="drop-zone">Drop a CSV here or choose a file
        <input id="csv" type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values">
        <small id="file-label">${esc(upload.file || 'CSV or TSV contact list')}</small>
      </label>
        ${field('List name', 'title', upload.title, { required: true, extra: 'maxlength="120" placeholder="e.g. Gauteng businesses"' })}
      <div id="mapping">${upload.columns.length ? mappingControls() : ''}</div>
      <div id="upload-preview">${uploadRows()}</div>
    </form></div>`;
}

function renderMail(mail) {
  return mail ? `<div class="mail"><strong>${esc(mail.subject || 'Subject is empty')}</strong>${mail.html
    ? `<iframe class="mail-design" title="Formatted email" sandbox="allow-same-origin" srcdoc="${esc(mail.html)}"></iframe>
      <details><summary>Plain-text version</summary><p>${esc(mail.body)}</p></details>`
    : `<p>${esc(mail.body || 'Message is empty')}</p>`}</div>`
    : empty('Your email preview will appear here.');
}

function testPreviewMarkup(preview) {
  return preview ? `<p class="muted">CSV recipient <strong>${esc(preview.email)}</strong></p>
    ${renderMail(preview.mail)}${preview.warnings ? `<p class="muted">${esc(preview.warnings)}</p>` : ''}` : renderMail(null);
}

function testPage() {
  return pageTitle(...pages.test) + `<div class="compose-grid">
    <form id="test-preview-form" class="stack">
      <label>Test CSV<textarea class="test-csv" name="csv" rows="7" required spellcheck="false" aria-describedby="test-csv-help"
        placeholder="name,email,company&#10;Lebo,lebo@example.com,Example Engineering">${esc(testDraft.csv)}</textarea></label>
      <p class="muted" id="test-csv-help">Paste the column headers and one contact row. The preview uses your ${templateEdits ? 'unsaved template edits' : 'saved template'}.</p>
      <div class="actions"><button type="submit" class="primary">Preview email</button><button type="button" id="sample-test-csv">Use sample row</button></div>
    </form>
    <section class="stack preview" aria-labelledby="test-preview-title">
      <h2 id="test-preview-title">Email preview</h2>
      <div id="test-preview" class="stack" aria-live="polite">${testPreviewMarkup(testDraft.preview)}</div>
      <form id="test-send-form" class="stack">
        ${field('Deliver to test inbox', 'recipient', testDraft.recipient, { type: 'email', required: true, extra: 'maxlength="254" placeholder="you@example.com"',
          note: 'This address receives the test. The CSV row supplies the personalization.' })}
        <p class="muted" id="test-provider"></p>
        <div><button type="submit" id="send-test" disabled>Send real test</button></div>
      </form>
    </section>
  </div>`;
}

function updateTestControls() {
  const button = $('#send-test');
  if (!button) return;
  button.disabled = !testDraft.preview || !state.messageTools || !state.connected || testDraft.sending;
  button.textContent = testDraft.sending ? 'Sending test…' : 'Send real test';
  const provider = $('#test-provider');
  const message = !state.messageTools ? 'Preview works now. Restart Outreach Control to enable test sending.'
    : state.connected ? esc(`Sends immediately through ${state.providerName}.`)
      : '<a href="#provider">Connect an email provider</a> to send a test.';
  if (provider.innerHTML !== message) provider.innerHTML = message;
}

function updateTestCsv(csv) {
  testDraft.csv = csv;
  testDraft.version++;
  testDraft.preview = null;
  $('#test-preview').innerHTML = testPreviewMarkup(null);
  updateTestControls();
}

async function previewTest(form) {
  const version = ++testDraft.version;
  const result = state.messageTools
    ? await api('test-preview', { csv: testDraft.csv, template: templateEdits })
    : await previewWithRunningServer(testDraft.csv, templateEdits);
  if (!form.isConnected || version !== testDraft.version) return;
  testDraft.preview = result;
  $('#test-preview').innerHTML = testPreviewMarkup(result);
  updateTestControls();
}

async function previewWithRunningServer(csv, template) {
  const { rows, sample } = await api('scan', { csv });
  if (rows.length !== 1) throw new Error('Include exactly one contact row below the header.');
  if (rows[0].status === 'invalid') throw new Error(rows[0].detail);
  if (!sample) throw new Error('Use a sample address for now. Restart Outreach Control to preview rows for addresses already on record.');
  const mail = await api('template-preview', { template: template ?? (await api('template')).current, sample: 'uploaded', contact: sample });
  return { email: sample.email, mail, warnings: rows[0].detail };
}

async function deliverTest() {
  if (!testDraft.preview || !state.messageTools || !state.connected || testDraft.sending) return;
  testDraft.sending = true;
  updateTestControls();
  try {
    const result = await api('test-send', { csv: testDraft.csv, template: templateEdits,
      recipient: testDraft.recipient, preview: testDraft.preview.mail });
    const detail = result.status === 'sent' ? `Test accepted for ${result.recipient}. Check your inbox.` : result.detail;
    showNotice(detail + (result.historyError ? ' The attempt could not be saved to Activity.' : ''), result.status !== 'sent');
  } finally {
    testDraft.sending = false;
    updateTestControls();
  }
}

const fieldTitle = key => fields[key] || titleCase(key);
function templatePage() {
  const saved = templateEdits || templateData.current;
  const generated = Object.entries(templateData.generated ?? {});
  const availableColumns = new Map([...templateData.custom, ...upload.columns].map(item => [item.key, item]));
  const options = [
    ...templateData.fields.map(key => [key, fieldTitle(key)]),
    ...[...availableColumns.values()].map(({ key, name }) => ['csv.' + key, `${name} (CSV column)`])
  ].map(([key, name]) => `<option value="${esc(key)}">${esc(name)}</option>`).join('');
  return pageTitle(...pages.template) + `<div class="stack">${steps('template')}
    <div class="template-files"><label>Load email wording<input type="file" id="template-file" accept=".txt,.json,text/plain,application/json">
      <small>TXT or JSON. <a href="#import">Upload a contact CSV instead</a>.</small></label>
      <div><button type="button" id="download-template">Download current template</button></div></div>
    <form id="template-form" class="stack">
      <div class="fields">${field('Organization / sender name', 'sender_name', saved.sender_name, { required: true, extra: 'maxlength="120"' })}
        ${field('Sender address', 'sender_address', saved.sender_address, { extra: 'maxlength="200"' })}
        ${field('Sender location', 'sender_location', saved.sender_location)}
        ${field('Website', 'sender_website', saved.sender_website, { type: 'url', extra: 'placeholder="https://example.com"' })}</div>
      <div class="compose-grid">
        <div class="stack">
          ${field('Subject', 'subject', saved.subject, { required: true, extra: 'maxlength="200"' })}
          ${field('Email heading', 'heading', saved.heading, { extra: 'maxlength="160"', note: 'Uses the subject if blank.' })}
          <label>Message<textarea name="body" rows="14" required>${esc(saved.body)}</textarea></label>
          ${generated.length ? `<details class="inline-help generated-wording">
            <summary>Edit what generated fields say</summary>
            <p class="muted">These phrases fill in <code>{{greeting}}</code>, <code>{{source_details}}</code>, and <code>{{sender_site_line}}</code>. Fields such as <code>{{name}}</code> come from the contact list.</p>
            <div class="stack">${generated.map(([key, { label, text, fields }]) => `<label>${esc(label)}
              <textarea name="${esc(key)}" rows="2" maxlength="500">${esc(saved[key] ?? text)}</textarea>
              ${fields.length ? `<small>Available fields ${fields.map(name => `<code>{{${esc(name)}}}</code>`).join(' ')}</small>` : ''}
            </label>`).join('')}</div>
          </details>` : ''}
          <fieldset class="stack email-images"><legend>Email images</legend>
            <p class="muted">Add optional images using public HTTPS links.</p>
            <div class="fields">${field('Primary image source', 'logo_url', saved.logo_url)}
              ${field('Primary image description', 'logo_alt', saved.logo_alt, { extra: 'maxlength="120"' })}
              ${field('Second image source', 'second_image_url', saved.second_image_url)}
              ${field('Second image description', 'second_image_alt', saved.second_image_alt, { extra: 'maxlength="120"' })}</div>
            <div class="actions"><button type="button" data-remove-image="logo_url">Remove primary image</button>
              <button type="button" data-remove-image="second_image_url">Remove second image</button></div>
          </fieldset>
          <div class="field-builder">
            <h2>Insert a field</h2>
            <div class="fields">
              <label>Field<select id="insert-field">${options}</select></label>
              <label>Fallback field<select id="insert-fallback"><option value="">None</option>${options}</select></label>
              ${field('Fallback text', 'fallback-text', '', { extra: 'placeholder="e.g. there"' })}
              <label>Insert in<select id="insert-target"><option value="body" ${templateTarget === 'body' ? 'selected' : ''}>Message</option>
                <option value="subject" ${templateTarget === 'subject' ? 'selected' : ''}>Subject</option></select></label>
            </div>
            <div class="actions"><button type="button" id="insert-token">Insert field</button><span class="muted"><code>{{name | company | "there"}}</code> uses the first available value.</span></div>
          </div>
          <div class="actions">
            <button class="primary" type="submit">Save template</button>
            <button type="button" id="apply-all-pending" aria-disabled="${Boolean(templateEdits)}">Update all pending</button>
            <button type="button" id="restore-template">Clear template</button>
          </div>
        </div>
        <section class="stack preview">
          <div class="section-header"><h2>Live preview</h2>
          <label class="visually-hidden" for="template-sample">Preview contact</label>
          <select id="template-sample">
            ${[['full', 'Complete contact'], ['company', 'Company only'], ['minimal', 'Email only'],
              ...(upload.sample ? [['uploaded', 'From your loaded file']] : []),
              ...(templateData.hasSample ? [['imported', 'Latest imported contact']] : [])]
              .map(([value, name]) => `<option value="${value}" ${value === templateSample ? 'selected' : ''}>${name}</option>`).join('')}
          </select></div>
          <div id="template-preview">${renderMail(null)}</div>
        </section>
      </div>
    </form></div>`;
}

function campaignTable() {
  const status = item => !item.approved ? 'draft' : item.waiting ? 'queued' : item.uncertain ? 'needs_review' : 'finished';
  return table(['List', 'Recipients', 'Status', ''], state.campaigns.map(item => [
    `<strong>${esc(item.title)}</strong><br><span class="muted">${formatDate(item.created)}</span>`,
    item.total, item.approved ? badge(status(item)) : `${badge('draft')} <span class="muted">${item.pending} without an individual review</span>`,
    `<button type="button" data-campaign="${item.id}">Open list</button>`
  ]), 'No contact lists yet. Import a CSV to create one.');
}

function sourceLink(value) {
  if (!value) return '—';
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol)) return `<a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(value)}</a>`;
  } catch {}
  return esc(value);
}

function reviewPage() {
  if (!activeCampaign) return pageTitle(...pages.review, action('Import contacts', 'import', true)) + `<div class="stack">${steps('review')}${campaignTable()}</div>`;
  const { campaign, contacts, selected, summary, offset, next } = activeCampaign;
  const profile = selected?.profile;
  const draft = !campaign.approved;
  const detail = draft ? `${summary.reviewed} of ${summary.eligible} eligible recipients reviewed`
    : `Approved ${formatDate(campaign.approved)} SAST · ${summary.accepted} accepted of ${summary.total} contacts`;
  return pageTitle(campaign.title, detail, '<button type="button" id="all-campaigns">All lists</button>') +
    `<div class="stack">${steps('review')}
    <div class="actions">
      ${next ? '<button type="button" id="next-review">Next unreviewed</button>' : ''}
      ${draft ? '<button type="button" id="apply-template">Apply saved template…</button>'
        : summary.queued && state.settings.paused ? '<button type="button" id="apply-template" data-queued="true">Update pending emails…</button>' : ''}
    </div>
    <div class="review-grid">
      <section class="recipient-browser">
        <h2>Recipients</h2>
        <div class="recipient-list">${contacts.map(person => `<button class="recipient" type="button" data-recipient="${person.id}"
          ${person.id === selected?.id ? 'aria-current="true"' : ''}>
          ${esc(person.name || person.company || person.email || 'Contact retained in ledger')}
          <small>${esc(person.email || '')}</small>${badge(person.outcome || (person.status === 'draft' && person.reviewed ? 'reviewed' : person.status))}
        </button>`).join('')}</div>
        <div class="section-footer">
          <button type="button" data-recipient-page="-40" ${offset ? '' : 'disabled'}>Previous</button>
          <small>${summary.total ? offset + 1 : 0}–${Math.min(offset + 40, summary.total)} of ${summary.total}</small>
          <button type="button" data-recipient-page="40" ${offset + 40 < summary.total ? '' : 'disabled'}>Next</button>
        </div>
      </section>
      <section class="stack">
        ${profile ? `<dl class="record"><dt>Email</dt><dd>${esc(profile.email)}</dd><dt>Company</dt><dd>${esc(profile.company || '—')}</dd>
          <dt>Source</dt><dd>${sourceLink(profile.public_source_url)}</dd><dt>Source date</dt><dd>${esc(profile.source_date || '—')}</dd>
          <dt>Website</dt><dd>${sourceLink(profile.company_website)}</dd><dt>Notes</dt><dd>${esc(profile.notes || '—')}</dd></dl>`
          : empty('Recipient details are unavailable.')}
        ${selected?.status === 'draft' ? `<details class="inline-help"><summary>Edit recipient details</summary>
          <form class="stack" id="edit-recipient"><div class="fields">${Object.entries(fields).filter(([key]) => key !== 'email')
            .map(([key, label]) => field(label, key, profile?.[key])).join('')}</div><div><button type="submit">Save details and refresh preview</button></div></form></details>` : ''}
        ${selected?.mail ? `<section><h2>Email preview</h2>${renderMail(selected.mail)}</section>` : ''}
        ${selected?.status === 'draft' && !selected.reviewed ? '<div><button class="primary" type="button" id="review-contact">Mark reviewed and continue</button></div>' : ''}
        ${selected?.status === 'needs_review' ? `<div class="stack"><p class="muted">Check your provider logs or Sent Items before resolving this attempt.</p>
          <div class="actions"><button type="button" data-resolve="sent">Confirm sent</button><button type="button" data-resolve="closed">Close as unconfirmed</button></div></div>` : ''}
      </section>
    </div>
    ${draft && summary.eligible ? `<form id="approve-form" class="approval">
      <div><h2>Queue ${summary.eligible} one-time invitation${summary.eligible === 1 ? '' : 's'}</h2>
      <p class="muted">Eligible addresses are shuffled. Each gets one attempt in your sending window.</p></div>
      <label class="check"><input type="checkbox" name="approved" required> I checked this contact list and template and approve sending.</label>
      <div><button type="submit" class="primary">Approve and queue list</button></div></form>` : ''}</div>`;
}

function schedulePage() {
  const settings = scheduleEdits ?? state.settings;
  return pageTitle(...pages.schedule) + `<div class="stack">${steps('schedule')}
    <form id="schedule-form" class="stack work-form">
      <fieldset><legend>Sending days</legend><div class="days">
      ${weekdays.map(([day, name]) => `<label><input type="checkbox" name="day" value="${day}" ${settings.weekdays.split(',').includes(day) ? 'checked' : ''}>
        <span title="${name}">${day}</span><span class="visually-hidden">${name}</span></label>`).join('')}</div></fieldset>
      <fieldset><legend>Daily sending window · SAST</legend><div class="fields">
        ${field('Opens at', 'start', settings.start, { type: 'time', required: true })}
        ${field('Closes at', 'end', settings.end, { type: 'time', required: true })}
      </div></fieldset>
      <fieldset><legend>Delivery pace</legend><div class="fields">
        ${field('Minutes between attempts', 'interval', settings.interval, { type: 'number', required: true, extra: 'min="1" max="10080" step="1"' })}
        ${field('Daily attempt limit', 'daily_cap', settings.daily_cap, { type: 'number', required: true, extra: 'min="0" max="1440" step="1"', note: '0 uses only the interval and sending window.' })}
      </div><div class="actions presets"><span class="muted">Quick picks</span>
        ${[15, 30, 60, 240].map(minutes => `<button type="button" data-interval="${minutes}">${minutes >= 60 ? minutes / 60 + ' hr' : minutes + ' min'}</button>`).join('')}</div></fieldset>
      <p class="muted" id="pace-preview"></p>
      <div class="actions"><button type="submit" class="primary">Save schedule</button>${action('Open monitor', 'overview')}</div>
    </form></div>`;
}

function providerFields(kind, values) {
  if (kind === 'graph') return `<section class="provider-steps">
    <h2>Sender display name</h2>
    <p>Recipients see the display name of the Microsoft 365 mailbox you sign in with. To change it, have your Microsoft 365 administrator update that mailbox’s display name.</p>
    <a href="https://learn.microsoft.com/en-us/microsoft-365/admin/add-users/change-a-user-name-and-email-address" target="_blank" rel="noopener noreferrer">Microsoft’s display name instructions</a>
  </section><div class="fields">
    ${field('Directory (tenant) ID', 'tenant', values.tenant, { required: true, extra: 'autocomplete="off"' })}
    ${field('Application (client) ID', 'client', values.client, { required: true, extra: 'autocomplete="off"' })}
  </div>`;
  const custom = kind === 'smtp' ? `<div class="fields">
    ${field('SMTP hostname', 'host', values.host, { required: true, extra: 'placeholder="smtp.example.com"' })}
    ${field('SMTP port', 'port', values.port ?? 587, { type: 'number', required: true, extra: 'min="1" max="65535"' })}
    <label>Encryption<select name="security"><option value="starttls" ${values.security === 'starttls' ? 'selected' : ''}>STARTTLS</option>
      <option value="tls" ${values.security === 'tls' ? 'selected' : ''}>Direct TLS</option></select></label>
    ${field('SMTP username', 'user', values.user, { required: true, extra: 'autocomplete="username"' })}
  </div>` : '';
  return `<div class="fields">
    ${field('From address', 'from', values.from, { type: 'email', required: true })}
    ${field('Reply-To address', 'replyTo', values.replyTo, { type: 'email', note: 'If blank, replies go to the From address.' })}
    ${field('Sender display name', 'sender', values.sender ?? state.senderName, { note: 'This is the name recipients see beside the From address.' })}
  </div>${custom}
  <div class="fields">${field(providers[kind].credential, 'secret', '', { type: 'password', required: true, extra: 'autocomplete="off" spellcheck="false"' })}</div>`;
}

function providerPage() {
  const active = state.provider;
  const kind = selectedProvider || active.kind;
  const provider = providers[kind];
  const values = kind === active.kind ? active : {};
  const connected = state.connected ? `${state.providerName}${active.from ? ' · ' + active.from : ''}` : 'No provider connected';
  return pageTitle(...pages.provider) + `<div class="stack">${steps('provider')}
    <div class="connection-strip"><div><h2>${esc(connected)}</h2>
      ${state.signInMessage ? `<p>${esc(state.signInMessage)}</p>` : ''}</div>
      ${state.connected ? '<button type="button" id="disconnect">Disconnect</button>' : ''}</div>
    <form id="provider-form" class="stack work-form">
      <label>Choose a provider<select name="kind" id="provider-kind">${Object.entries(providers)
        .map(([id, item]) => `<option value="${id}" ${id === kind ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select></label>
      <section class="provider-steps"><h2>Set up ${esc(provider.name)}</h2>
        <ol>${provider.steps.map(step => `<li>${esc(step)}</li>`).join('')}</ol>
        <a href="${provider.link[1]}" target="_blank" rel="noopener noreferrer">${provider.link[0]}</a>
      </section>
      ${providerFields(kind, values)}
      <div class="actions"><button type="submit" class="primary">${kind === 'graph' ? 'Sign in with Microsoft' : ['resend', 'sendgrid'].includes(kind) ? 'Load API key' : 'Verify and connect'}</button></div>
    </form></div>`;
}

const activityLabels = { all: 'All events', sent: 'Sent emails', replies: 'Replies', declined: 'Declines' };
const activityEmpty = {
  all: 'Queue changes and send outcomes will appear here.', sent: 'Sent emails will appear here.',
  replies: 'Recorded replies will appear here.', declined: 'Recorded declines and unsubscribes will appear here.'
};

function activityTable() {
  return table(['Time · SAST', 'Status', 'Contact / list', 'Details'], activity.rows.map(item => [
    `<span class="nowrap">${formatDate(item.time)}</span>`, badge(item.status),
    `${esc(item.email || (item.contact ? 'Contact #' + item.contact : '—'))}${item.title ? `<br><span class="muted">${esc(item.title)}</span>` : ''}`,
    state.messageTools && (item.status === 'sent' || item.status.startsWith('test_'))
      ? `<button class="activity-message-link" type="button" data-activity-message="${item.id}">${esc(item.subject || 'View email')}</button><br>${esc(item.detail)}`
      : `${esc(item.detail)}${item.status === 'needs_review' && item.campaignId ? ` <button type="button" data-review-list="${item.campaignId}" data-review-id="${item.contact}">Open review</button>` : ''}`
  ]), activityEmpty[activityFilter]) + `<div class="section-footer actions">
    <button type="button" id="older" ${activity.older ? '' : 'disabled'}>Older events</button>
    <button type="button" id="newer" ${logPages.length > 1 ? '' : 'disabled'}>Newer events</button></div>`;
}

function activityMessageMarkup(message) {
  const from = message.sender?.from && (message.sender.name ? `${message.sender.name} <${message.sender.from}>` : message.sender.from);
  return `<div class="section-header"><h2 id="activity-message-title" tabindex="-1">${message.status.startsWith('test_') ? 'Test email details' : 'Sent email details'}</h2>
    <button type="button" id="close-activity-message">Back to activity log</button></div>
    <div class="compose-grid">
      <div class="stack">
        <dl class="message-meta">
          ${[[message.title, 'List'], [from, 'From'], [message.recipient, 'To'], [message.sender?.replyTo, 'Reply-To'], [message.sender?.provider, 'Provider']]
            .filter(([value]) => value).map(([value, label]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}
        </dl>
        ${message.mail ? renderMail(message.mail) : empty('The subject and body are unavailable for this older send.')}
      </div>
      <section class="preview" aria-labelledby="message-timeline-title"><h3 id="message-timeline-title">Email activity</h3>
        <ol class="signal-feed">${message.events.map(item => `<li class="${esc(item.status)}"><div><strong>${esc(labels[item.status] || titleCase(item.status))}</strong>
          <time datetime="${new Date(item.time).toISOString()}">${formatDate(item.time)} SAST</time></div><p>${esc(item.detail)}</p></li>`).join('')}</ol>
      </section>
    </div>`;
}

async function openActivityMessage(id) {
  const page = $('#activity-message');
  const current = ++activityDetailRequest;
  const result = await api('activity-message?id=' + id);
  if (!page.isConnected || current !== activityDetailRequest) return;
  page.dataset.message = id;
  page.innerHTML = activityMessageMarkup(result);
  page.hidden = false;
  $('#activity-message-title').focus();
}

function activityPage() {
  return pageTitle(...pages.activity) + `<div class="stack">${steps('activity')}
    <form class="stack work-form" id="outcome-form"><h2>Record a reply or prior contact</h2>
      <div class="fields">${field('Recipient email', 'email', '', { type: 'email', required: true })}
      <label>Outcome<select name="outcome"><option value="refused">No thanks</option>
        <option value="unsubscribed">Unsubscribed</option><option value="subscribed">Subscribed by reply</option>
        <option value="replied">Other reply</option><option value="suppressed">Already contacted / do not contact</option></select></label></div>
      <div><button type="submit" class="primary">Record outcome</button></div>
    </form>
    <section class="stack" id="activity-message" hidden aria-labelledby="activity-message-title"></section>
    <section><div class="section-header"><h2>Activity log</h2>${state.messageTools ? `<div class="actions filters" role="group" aria-label="Activity filter">
      ${Object.entries(activityLabels).map(([filter, label]) => `<button type="button" data-activity-filter="${filter}" aria-pressed="${filter === activityFilter}">${label}</button>`).join('')}
    </div>` : '<p class="muted">Restart Outreach Control to enable sent email details.</p>'}</div><div id="activity-table">${activityTable()}</div></section>
    </div>`;
}

function guidePage() {
  return pageTitle(...pages.guide) + `<div class="flow-guide">${['provider', 'template', 'import', 'review', 'schedule', 'activity']
    .map((key, index) => `<section><span class="flow-number">${index + 1}</span><div><h2>${guide[key][0]}</h2>
      <p>${guide[key][1]}</p>${action('Open ' + pages[key][0].toLowerCase(), key)}</div></section>`).join('')}
    <section><span class="flow-number">◎</span><div><h2>Start or pause the queue</h2>
    <p>Once a provider is connected, use the control in the header from any tab. You can check totals in Monitor. Keep the app running and your computer awake while sending.</p>${action('Open monitor', 'overview')}</div></section>
    </div>`;
}

const setupFlow = [
  ['provider', 'Connect email', 'Pick a provider and follow its sign-in steps.'],
  ['template', 'Email wording', 'Write your message or load a TXT or JSON template.'],
  ['schedule', 'Set the pace', 'Choose when sending opens and how long to wait between emails.'],
  ['import', 'Upload CSV', 'Choose your contact list. The app shows how many addresses are eligible.'],
  ['overview', 'Monitor', 'Press Play when you’re ready. The monitor shows progress.']
];

function setupPage() {
  return pageTitle(...pages.setup, action('Browse all instructions', 'guide')) +
    `<div class="onboarding">
      <div class="setup-note">
        <h2>Before you press Play</h2>
        <ul>
          <li>Use a sender you control and a mailbox where someone can read replies.</li>
          <li>Keep the app running and the computer awake. Reconnect after a restart.</li>
          <li>Play starts actual email delivery when your schedule allows it. Check the sender, schedule, and eligible count before starting. Missing emails and previous contacts are skipped.</li>
          <li>Keep the database when moving to another computer. It remembers which addresses have already been processed.</li>
        </ul>
        <div class="actions">${action('Start setup', 'provider', true)}${action('Open monitor', 'overview')}</div>
      </div>
      <ol class="setup-checklist">${setupFlow.map(([key, title, text]) => `<li><a href="#${key}">${esc(title)}</a><p>${esc(text)}</p></li>`).join('')}</ol>
    </div>`;
}

function wizard() {
  const el = $('#setup-steps');
  if (!wizardActive || route === 'setup' || route === 'overview') {
    el.hidden = true;
    return;
  }
  const current = setupFlow.findIndex(([key]) => key === route);
  const next = current < 0 ? 0 : current + 1;
  const nextAction = [1, 2].includes(current)
    ? '<button class="primary" type="button" id="setup-next">Save and continue</button>'
    : next < setupFlow.length ? action(current === 0 && !state.connected ? 'Skip connection for now' : 'Continue to ' + setupFlow[next][1].toLowerCase(), setupFlow[next][0]) : '';
  el.hidden = false;
  el.innerHTML = `<div class="setup-rail"><ol aria-label="Setup progress">${setupFlow.map(([key, title], index) =>
      `<li><a href="#${key}" ${route === key ? 'aria-current="step"' : ''}><span>${index + 1}</span>${title}</a></li>`).join('')}</ol>
      <div class="actions">${nextAction}
      <button id="close-setup" type="button">Close setup steps</button></div></div>`;
}

const renderers = { overview, import: importPage, template: templatePage, test: testPage, review: reviewPage,
  schedule: schedulePage, provider: providerPage, activity: activityPage, guide: guidePage, setup: setupPage };

function draw() {
  if (!state || (route === 'template' && !templateData)) return;
  mountHub();
  if (route !== 'overview') $('#page').innerHTML = renderers[route]();
  liveUI();
  wizard();
  if (route === 'template') planPreview();
  if (route === 'schedule') showPace();
}

async function sync() {
  const next = await api('state');
  if (state && next.latest?.status === 'sent' && state.latest?.time !== next.latest.time) {
    document.body.dataset.event = 'accepted';
    setTimeout(() => { delete document.body.dataset.event; }, 2300);
  }
  state = next;
  lastSync = Date.now();
  liveUI();
}

function showWorkspace() {
  const dialog = $('#workbench');
  if (route === 'overview') {
    if (dialog.open) {
      dialog.close();
      if (dialogOpener?.isConnected && dialogOpener !== document.body) dialogOpener.focus({ preventScroll: true });
      else $('.sidebar a[href="#overview"]').focus({ preventScroll: true });
    }
    return;
  }
  dialog.setAttribute('aria-label', pages[route][0]);
  if (!dialog.open) {
    dialogOpener = document.activeElement;
    dialog.showModal();
  }
  $('.drawer-content').scrollTop = 0;
}

async function loadRoute() {
  const [key, filter] = location.hash.slice(1).split('/');
  if (key !== 'test') testDraft.preview = null;
  route = Object.hasOwn(renderers, key) ? key : 'overview';
  if (route === 'setup') {
    wizardActive = true;
    sessionStorage.removeItem('outreach-setup-hidden');
  }
  const current = ++revision;
  document.body.dataset.mode = route;
  document.querySelectorAll('.orbit-nav a').forEach(link => {
    if (link.hash !== '#overview') link.setAttribute('aria-haspopup', 'dialog');
    if (link.hash === '#' + route) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  mountHub();
  showWorkspace();
  liveUI();
  showNotice();
  if (route === 'template') {
    $('#page').innerHTML = pageTitle(...pages.template) + empty('Loading saved template…');
    templateData = await api('template');
  }
  if (current !== revision) return;
  draw();
  if (route === 'import' && redirectedContactFile) {
    const file = redirectedContactFile;
    redirectedContactFile = undefined;
    await pickFile(file);
  }
  if (route === 'activity') await readActivity([null], Object.hasOwn(activityLabels, filter) ? filter : 'all');
  if (routeNotice) {
    showNotice(routeNotice);
    routeNotice = '';
  }
}

async function work(control, task) {
  if (control?.disabled) return;
  if (control) control.disabled = true;
  showNotice();
  try { await task(); }
  catch (error) { showNotice(error.message, true); }
  finally { if (control?.isConnected) control.disabled = false; }
}

async function openCampaign(id, { offset = 0, person, locate = false } = {}) {
  const current = ++campaignRequest;
  const params = new URLSearchParams({ id, offset });
  if (person) params.set('contact', person);
  if (locate) params.set('locate', '1');
  const result = await api('campaign?' + params);
  if (current !== campaignRequest) return;
  const updated = JSON.stringify(activeCampaign) !== JSON.stringify(result);
  activeCampaign = result;
  if (updated && route === 'review') draw();
}

async function readActivity(pages = logPages, filter = activityFilter) {
  const current = ++logRequest;
  const cursor = pages.at(-1);
  const params = new URLSearchParams();
  if (cursor) params.set('before', cursor);
  params.set('filter', filter);
  loadingActivity = true;
  const next = await api('activity?' + params).finally(() => {
    if (current === logRequest) loadingActivity = false;
  });
  if (current !== logRequest) return;
  const changed = activityFilter !== filter || logPages.length !== pages.length;
  activityFilter = filter;
  logPages = pages;
  if (!changed && JSON.stringify(activity) === JSON.stringify(next)) return;
  activity = next;
  if (route === 'activity' && $('#activity-table')) {
    $('#activity-table').innerHTML = activityTable();
    document.querySelectorAll('[data-activity-filter]').forEach(button => {
      button.setAttribute('aria-pressed', button.dataset.activityFilter === activityFilter);
    });
  }
}

async function scanFile(mapping, newFile = false) {
  const current = ++scanVersion;
  const result = await api('scan', { csv: upload.csv, mapping });
  if (current !== scanVersion) return;
  upload = { ...upload, ...result, status: 'all', page: 0 };
  if (route !== 'import') return;
  if (newFile) $('#mapping').innerHTML = mappingControls();
  $('#upload-preview').innerHTML = uploadRows();
}

async function pickFile(file) {
  if (!file) return;
  const current = ++scanVersion;
  upload = { csv: '', title: upload.title || file.name.replace(/\.[^.]+$/, '').slice(0, 120), file: file.name,
    mapping: {}, columns: [], rows: [], counts: {}, status: 'all', page: 0 };
  $('#file-label').textContent = file.name;
  $('#mapping').innerHTML = '';
  $('#upload-preview').innerHTML = empty('Reading your contact list…');
  $('#import-form [name=title]').value = upload.title;
  try {
    const csv = await file.text();
    if (current !== scanVersion) return;
    upload.csv = csv;
    await scanFile({}, true);
  } catch (error) {
    if (route === 'import') $('#upload-preview').innerHTML = '';
    throw error;
  }
}

function clearUpload() {
  upload = { csv: '', title: '', file: '', mapping: {}, columns: [], rows: [], counts: {}, status: 'all', page: 0 };
  if (templateSample === 'uploaded') templateSample = 'full';
}

async function play() {
  if (playBusy) return;
  if (upload.file && (!upload.counts.valid || upload.mapping.email < 0)) {
    if (route !== 'import') jump('import', 'Choose a file with eligible email addresses, then press Play.');
    else throw new Error('This file has no eligible addresses. Check the email column and skipped rows.');
    return;
  }
  playBusy = true;
  liveUI();
  const staged = upload.csv ? { csv: upload.csv, title: upload.title.trim(), mapping: upload.mapping } : {};
  try {
    if (!state.connected) {
      if (staged.csv) {
        if (templateEdits) await api('template', templateEdits);
        await api('import', staged);
        templateEdits = undefined;
        clearUpload();
        await sync();
        jump('provider', 'List saved. Connect your email provider, then press Play to start sending.');
      } else {
        jump('provider', 'Connect an email provider before pressing Play.');
      }
      return;
    }
    if (!staged.csv && !state.metrics.queued && (!state.currentList || state.currentList.approved)) {
      jump('import', 'Load a contact list to get ready to send.');
      return;
    }
    const result = await api('play', { confirmed: true, template: templateEdits || undefined, ...staged });
    templateEdits = undefined;
    clearUpload();
    wizardActive = false;
    await sync();
    jump('overview', `${result.queued} invitation${result.queued === 1 ? '' : 's'} queued. Sending follows your saved schedule.`);
  } finally {
    playBusy = false;
    liveUI();
  }
}

function collectTemplate() {
  const form = $('#template-form');
  const keys = [...templateKeys, ...Object.keys(templateData.generated ?? {})];
  return Object.fromEntries(keys.map(key => [key, form.elements[key].value]));
}

async function loadTemplateFile(file) {
  if (!file) return;
  if (/\.(csv|tsv)$/i.test(file.name)) {
    redirectedContactFile = file;
    jump('import', 'Contact list loaded in Contacts. Your email template is unchanged.');
    return;
  }
  const raw = (await file.text()).replace(/^\uFEFF/, '');
  const current = collectTemplate();
  if (file.name.toLowerCase().endsWith('.json')) {
    let input;
    try { input = JSON.parse(raw); }
    catch { throw new Error('This JSON file couldn’t be read. Use a downloaded template or a plain-text file.'); }
    if (!input || typeof input.body !== 'string') throw new Error('The JSON template must include a body field.');
    for (const key of Object.keys(current)) if (typeof input[key] === 'string') current[key] = input[key];
  } else {
    const header = raw.match(/^Subject:[ \t]*([^\r\n]+)\r?\n/i);
    if (header) current.subject = header[1].trim();
    current.body = raw.slice(header?.[0].length || 0).trim();
  }
  await api('template', current);
  templateEdits = undefined;
  templateData = await api('template');
  await sync();
  if (route === 'template') draw();
  showNotice('Template loaded and saved. Play will use it for new lists.');
}

function downloadTemplate() {
  const blob = new Blob([JSON.stringify(collectTemplate(), null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'outreach-template.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function planPreview() {
  updateTemplateActions();
  const current = ++previewVersion;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    try {
      if (route !== 'template') return;
      const sample = templateSample === 'uploaded' && !upload.sample ? 'full' : templateSample;
      const result = await api('template-preview', { template: collectTemplate(), sample,
        ...(sample === 'uploaded' ? { contact: upload.sample } : {}) });
      if (current === previewVersion && route === 'template') $('#template-preview').innerHTML = renderMail(result);
    } catch (error) {
      if (current === previewVersion && route === 'template') $('#template-preview').innerHTML = empty(error.message);
    }
  }, 220);
}

function updateTemplateActions() {
  $('#apply-all-pending')?.setAttribute('aria-disabled', String(Boolean(templateEdits)));
}

function insertToken() {
  const form = $('#template-form');
  const target = form.elements[$('#insert-target').value];
  const parts = [$('#insert-field').value, $('#insert-fallback').value];
  const fallback = form.elements['fallback-text'].value.trim();
  if (fallback && /[{}]/.test(fallback)) throw new Error('Fallback text can’t contain braces.');
  if (fallback) parts.push(JSON.stringify(fallback));
  const token = '{{' + [...new Set(parts.filter(Boolean))].join(' | ') + '}}';
  target.setRangeText(token, target.selectionStart, target.selectionEnd, 'end');
  target.focus();
  templateEdits = collectTemplate();
  planPreview();
}

function showPace() {
  const form = $('#schedule-form');
  if (!form) return;
  const mins = text => text.split(':').reduce((hour, num) => hour * 60 + Number(num), 0);
  const interval = Number(form.elements.interval.value);
  const window = (mins(form.elements.end.value) - mins(form.elements.start.value) + 1440) % 1440;
  const max = Math.min(Math.ceil(window / interval), Number(form.elements.daily_cap.value) || Infinity);
  $('#pace-preview').textContent = Number.isFinite(max) && interval && window
    ? `Up to ${max} attempt${max === 1 ? '' : 's'} per window, subject to provider limits and the previous send time.`
    : 'Choose an interval and two different window times.';
}

function jump(hash, notice = '') {
  if (notice) routeNotice = notice;
  if (location.hash !== '#' + hash) location.hash = hash;
  else loadRoute().catch(error => showNotice(error.message, true));
}

function dismissWorkspace() {
  history.replaceState(null, '', '#overview');
  loadRoute().catch(error => showNotice(error.message, true));
}

const workbench = $('#workbench');
$('.drawer-tabs').innerHTML = document.querySelector('main .orbit-nav').innerHTML;
workbench.addEventListener('cancel', event => {
  event.preventDefault();
  dismissWorkspace();
});
workbench.addEventListener('pointerdown', event => { pressedBackdrop = event.target === workbench; });
workbench.addEventListener('click', event => {
  if (pressedBackdrop && event.target === workbench) dismissWorkspace();
  pressedBackdrop = false;
});

window.addEventListener('hashchange', () => {
  loadRoute().catch(error => showNotice(error.message, true));
});

document.addEventListener('focusin', event => {
  if (event.target.closest('#template-form') && ['subject', 'body'].includes(event.target.name)) {
    templateTarget = event.target.name;
    $('#insert-target').value = templateTarget;
  }
});

document.addEventListener('input', event => {
  const target = event.target;
  if (target.name === 'title' && target.closest('#import-form')) upload.title = target.value;
  if (target.closest('#template-form') && (templateKeys.includes(target.name) || Object.hasOwn(templateData.generated ?? {}, target.name))) {
    templateEdits = collectTemplate();
    planPreview();
  }
  if (target.closest('#schedule-form')) captureSchedule();
  if (target.closest('#test-preview-form')) updateTestCsv(target.value);
  if (target.closest('#test-send-form')) testDraft.recipient = target.value;
});

document.addEventListener('change', async event => {
  const target = event.target;
  if (target.id === 'csv') await work(null, () => pickFile(target.files[0]));
  if (target.dataset.map) {
    upload.mapping[target.dataset.map] = Number(target.value);
    $('#upload-preview').innerHTML = empty('Checking the updated mapping…');
    await work(null, () => scanFile(upload.mapping));
  }
  if (target.id === 'provider-kind') {
    selectedProvider = target.value;
    draw();
    $('#provider-kind').focus();
  }
  if (target.id === 'template-sample') {
    templateSample = target.value;
    planPreview();
  }
  if (target.id === 'template-file') await work(null, () => loadTemplateFile(target.files[0]));
  if (target.id === 'insert-target') templateTarget = target.value;
});

document.addEventListener('dragover', event => {
  const zone = event.target.closest('#drop-zone');
  if (!zone) return;
  event.preventDefault();
  zone.classList.add('dragging');
});
document.addEventListener('dragleave', event => {
  const zone = event.target.closest('#drop-zone');
  if (zone && !zone.contains(event.relatedTarget)) zone.classList.remove('dragging');
});
document.addEventListener('drop', event => {
  const zone = event.target.closest('#drop-zone');
  if (!zone) return;
  event.preventDefault();
  zone.classList.remove('dragging');
  work(null, () => pickFile(event.dataTransfer.files[0]));
});

document.addEventListener('click', async event => {
  if (event.target.closest('.skip-link')) {
    event.preventDefault();
    $('#workspace').focus();
    return;
  }
  const button = event.target.closest('button');
  if (!button || button.type === 'submit') return;
  if (button.id === 'close-workbench') {
    dismissWorkspace();
    return;
  }
  await work(button, async () => {
    if (button.dataset.removeImage) {
      const source = button.form.elements[button.dataset.removeImage];
      source.value = '';
      templateEdits = collectTemplate();
      planPreview();
      source.focus();
    }
    if (button.id === 'sample-test-csv') {
      const csv = 'name,email,company,public_source_url\nLebo Mokoena,lebo@example.com,Example Engineering,https://example.com/contact';
      const input = $('#test-preview-form textarea');
      input.value = csv;
      updateTestCsv(csv);
      input.focus();
    }
    if (button.id === 'toggle' || button.id === 'drawer-toggle') {
      const runs = state.connected && !state.settings.paused && Boolean(state.metrics.queued || state.metrics.sending);
      if (runs) {
        await api('queue', { paused: true });
        await sync();
        showNotice('Queue paused. Press Play to continue.');
      } else await play();
    }
    if (button.dataset.filter) {
      upload.status = button.dataset.filter;
      upload.page = 0;
      $('#upload-preview').innerHTML = uploadRows();
      document.querySelector(`[data-filter="${upload.status}"]`)?.focus();
    }
    if (button.dataset.uploadPage) {
      upload.page += Number(button.dataset.uploadPage);
      $('#upload-preview').innerHTML = uploadRows();
      $('#upload-preview [data-upload-page]:not(:disabled)')?.focus();
    }
    if (button.dataset.campaign) await openCampaign(button.dataset.campaign);
    if (button.dataset.reviewList) {
      await openCampaign(button.dataset.reviewList, { person: button.dataset.reviewId, locate: true });
      jump('review');
    }
    if (button.id === 'all-campaigns') {
      activeCampaign = undefined;
      campaignRequest++;
      await sync();
      draw();
    }
    if (button.dataset.recipient) {
      await openCampaign(activeCampaign.campaign.id, { offset: activeCampaign.offset, person: button.dataset.recipient });
      document.querySelector(`[data-recipient="${button.dataset.recipient}"]`)?.focus();
    }
    if (button.dataset.recipientPage) await openCampaign(activeCampaign.campaign.id, { offset: activeCampaign.offset + Number(button.dataset.recipientPage) });
    if (button.id === 'next-review') await openCampaign(activeCampaign.campaign.id, { person: activeCampaign.next, locate: true });
    if (button.id === 'review-contact') {
      const { campaign, selected, offset } = activeCampaign;
      await api('review', { id: selected.id });
      await openCampaign(campaign.id, { offset, person: selected.id });
      if (activeCampaign.next) await openCampaign(campaign.id, { person: activeCampaign.next, locate: true });
      showNotice(activeCampaign.next ? 'Recipient reviewed. Showing the next contact.' : 'All eligible recipients are reviewed.');
    }
    if (button.id === 'apply-template') {
      const queued = button.dataset.queued === 'true';
      if (!window.confirm(queued ? 'Apply the saved template to pending emails in this list? The queue will stay paused.'
        : 'Apply the saved template to this draft and reset its recipient reviews?')) return;
      const id = activeCampaign.campaign.id;
      const { first, updated } = await api('apply-template', { id, queued });
      await openCampaign(id, { person: first, locate: true });
      showNotice(queued ? `Updated ${updated} pending emails. Check the preview before pressing Play.`
        : 'Template applied. Check the refreshed previews before approving.');
    }
    if (button.dataset.resolve) {
      const { campaign, selected, offset } = activeCampaign;
      await api('resolve', { id: selected.id, accepted: button.dataset.resolve === 'sent' });
      await openCampaign(campaign.id, { offset, person: selected.id });
      showNotice('Delivery review recorded.');
    }
    if (button.id === 'insert-token') insertToken();
    if (button.id === 'download-template') downloadTemplate();
    if (button.id === 'apply-all-pending') {
      if (templateEdits) {
        showNotice('Save the template first to apply your latest changes.', true);
        return;
      }
      const { updated, lists } = await api('apply-pending-template', {});
      showNotice(updated ? `Updated ${updated} pending email${updated === 1 ? '' : 's'} across ${lists} list${lists === 1 ? '' : 's'}.`
        : 'There are no draft or queued emails to update.');
    }
    if (button.id === 'setup-next') {
      const form = route === 'template' ? $('#template-form') : $('#schedule-form');
      if (!form?.reportValidity()) return;
      if (route === 'template') {
        await api('template', collectTemplate());
        templateEdits = undefined;
        await sync();
        jump('schedule', 'Template saved.');
      } else {
        await saveSchedule(new FormData(form));
        jump('import', 'Schedule saved. Load the list you want to send.');
      }
    }
    if (button.id === 'close-setup') {
      wizardActive = false;
      sessionStorage.setItem('outreach-setup-hidden', '1');
      wizard();
    }
    if (button.id === 'restore-template') {
      templateEdits = { ...templateData.defaults };
      draw();
      showNotice('Template fields cleared in the editor.');
    }
    if (button.dataset.interval) {
      $('#schedule-form [name=interval]').value = button.dataset.interval;
      captureSchedule();
    }
    if (button.id === 'disconnect') {
      await api('disconnect', {});
      await sync();
      draw();
      showNotice('Provider disconnected and the queue is paused.');
    }
    if (button.id === 'older' && activity.older) await readActivity([...logPages, activity.older]);
    if (button.id === 'newer' && logPages.length > 1) await readActivity(logPages.slice(0, -1));
    if (button.dataset.activityFilter) {
      history.replaceState(null, '', '#activity/' + button.dataset.activityFilter);
      await readActivity([null], button.dataset.activityFilter);
    }
    if (button.dataset.activityMessage) await openActivityMessage(button.dataset.activityMessage);
    if (button.id === 'close-activity-message') {
      const detail = $('#activity-message');
      activityDetailRequest++;
      detail.hidden = true;
      const returnTo = $(`[data-activity-message="${detail.dataset.message}"]`) || $('[data-activity-filter][aria-pressed="true"]');
      returnTo?.focus();
    }
  });
});

function captureSchedule() {
  const data = new FormData($('#schedule-form'));
  scheduleEdits = { ...Object.fromEntries(data), weekdays: data.getAll('day').join(',') };
  showPace();
}

async function saveSchedule(data) {
  const values = Object.fromEntries(data);
  await api('schedule', { ...values, weekdays: data.getAll('day'), interval: Number(values.interval), daily_cap: Number(values.daily_cap) });
  scheduleEdits = undefined;
  await sync();
}

document.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  if (form.id === 'test-send-form') {
    testDraft.recipient = form.elements.recipient.value;
    await work(null, deliverTest);
    return;
  }
  const data = new FormData(form, event.submitter ?? undefined);
  const values = Object.fromEntries(data);
  await work(event.submitter, async () => {
    if (form.id === 'test-preview-form') await previewTest(form);
    if (form.id === 'import-form') {
      if (values.intent !== 'save') {
        await play();
        return;
      }
      if (templateEdits) {
        await api('template', templateEdits);
        templateEdits = undefined;
      }
      const result = await api('import', { csv: upload.csv, title: values.title, mapping: upload.mapping });
      clearUpload();
      await sync();
      jump('overview', `${result.imported} eligible contacts saved. Press Play when you’re ready to send.`);
    }
    if (form.id === 'template-form') {
      const submittedEdits = templateEdits;
      await api('template', collectTemplate());
      templateData = await api('template');
      if (templateEdits === submittedEdits) templateEdits = undefined;
      updateTemplateActions();
      await sync();
      showNotice('Template saved. Use Update all pending to apply it across your draft and queued emails.');
    }
    if (form.id === 'edit-recipient') {
      await api('edit-contact', { id: activeCampaign.selected.id, profile: values });
      await openCampaign(activeCampaign.campaign.id, { offset: activeCampaign.offset, person: activeCampaign.selected.id });
      showNotice('Recipient details saved. Check the refreshed preview.');
    }
    if (form.id === 'approve-form') {
      const { campaign, summary } = activeCampaign;
      await api('approve', { id: campaign.id, approved: values.approved === 'on', approveRemaining: summary.reviewed < summary.eligible });
      await sync();
      await openCampaign(activeCampaign.campaign.id);
      showNotice(state.settings.paused ? 'List shuffled and queued. Resume when your sender is ready.' : 'List shuffled and queued.');
    }
    if (form.id === 'schedule-form') {
      await saveSchedule(data);
      showNotice('Sending schedule saved.');
    }
    if (form.id === 'provider-form') {
      const result = await api('connect', values);
      if (form.elements.secret) form.elements.secret.value = '';
      if (result.url) { location.assign(result.url); return; }
      await sync();
      draw();
      showNotice(state.signInMessage);
    }
    if (form.id === 'outcome-form') {
      await api('outcome', values);
      form.reset();
      await sync();
      await readActivity([null]);
      const detail = $('#activity-message');
      if (detail && !detail.hidden) await openActivityMessage(detail.dataset.message);
      showNotice('Recipient outcome recorded.');
    }
  });
});

await work(null, async () => {
  await sync();
  wizardActive = !state.setupComplete && !sessionStorage.getItem('outreach-setup-hidden');
  if (wizardActive && !location.hash) history.replaceState(null, '', '#setup');
  await loadRoute();
});

setInterval(updateMonitorClock, 1000);

setInterval(async () => {
  if (refreshing) return;
  refreshing = true;
  try {
    await sync();
    if (route === 'activity' && !loadingActivity && logPages.length === 1 && !$('#activity-table')?.contains(document.activeElement)) await readActivity();
    if (route === 'review' && activeCampaign?.campaign.approved && !$('#page').contains(document.activeElement)) {
      await openCampaign(activeCampaign.campaign.id, { offset: activeCampaign.offset, person: activeCampaign.selected?.id });
    }
  } catch (error) {
    updateMonitorClock();
    if (!state) showNotice(error.message, true);
  } finally {
    refreshing = false;
  }
}, 2500);
