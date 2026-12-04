import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { defaultTemplate, normalizeEmail, renderMail, scanCsv, validateTemplate } from './contacts.mjs';

const now = () => Date.now();
const day = 86400000;
export const timezone = 'Africa/Johannesburg';
const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, dateStyle: 'short' });
const weekday = new Intl.DateTimeFormat('en', { timeZone: timezone, weekday: 'short' });
const minute = 60000;
const sastOffset = 120 * minute;
const midnight = timestamp => Math.floor((timestamp + sastOffset) / day) * day - sastOffset;
const timeOffset = value => (Number(value.slice(0, 2)) * 60 + Number(value.slice(3))) * minute;
const replyEvents = "'replied', 'refused', 'subscribed', 'unsubscribed'";
const activityFilters = {
  sent: "AND a.status IN ('sent', 'test_sent')",
  replies: `AND a.status IN (${replyEvents})`,
  declined: "AND a.status IN ('refused', 'unsubscribed')"
};

function nextScheduledAttempt(settings, timestamp) {
  const today = midnight(timestamp);
  const capped = settings.daily_cap && settings.today_attempts >= settings.daily_cap;
  const eligibleAt = Math.max(timestamp, settings.hold_until, settings.last_attempt + settings.interval * minute,
    capped ? today + day : today);
  const opening = timeOffset(settings.start);
  const closing = timeOffset(settings.end) + (settings.start > settings.end ? day : 0);
  const allowed = settings.weekdays.split(',');
  const earliestDay = midnight(eligibleAt);
  for (let offset = -1; offset <= 7; offset++) {
    const start = earliestDay + offset * day;
    const candidate = Math.max(eligibleAt, start + opening);
    if (candidate < start + closing && allowed.includes(weekday.format(start))) return candidate;
  }
  return null;
}

export function openStore(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA secure_delete = ON;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS control (
      id INTEGER PRIMARY KEY CHECK (id = 1), key TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 1,
      interval INTEGER NOT NULL DEFAULT 240, start TEXT NOT NULL DEFAULT '08:00',
      end TEXT NOT NULL DEFAULT '17:00', last_attempt INTEGER NOT NULL DEFAULT 0,
      hold_until INTEGER NOT NULL DEFAULT 0, message TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY, title TEXT NOT NULL, created INTEGER NOT NULL, approved INTEGER
    );
    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY, digest TEXT UNIQUE NOT NULL, campaign INTEGER REFERENCES campaigns(id),
      profile TEXT, mail TEXT, status TEXT NOT NULL, outcome TEXT, reviewed INTEGER,
      updated INTEGER NOT NULL, finalized INTEGER, sent INTEGER
    );
    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY, contact INTEGER REFERENCES contacts(id), campaign INTEGER REFERENCES campaigns(id),
      status TEXT NOT NULL, detail TEXT NOT NULL, time INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS activity_messages (
      activity INTEGER PRIMARY KEY REFERENCES activity(id) ON DELETE CASCADE,
      recipient TEXT NOT NULL, mail TEXT NOT NULL, sender TEXT, started INTEGER
    );
    CREATE TABLE IF NOT EXISTS preferences (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS contacts_campaign ON contacts(campaign, id);
    CREATE INDEX IF NOT EXISTS contacts_status ON contacts(status, id);
    CREATE INDEX IF NOT EXISTS activity_contact ON activity(contact, id);
    CREATE INDEX IF NOT EXISTS activity_campaign ON activity(campaign, id);
  `);
  const query = (sql, ...args) => db.prepare(sql).all(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  for (const [table, column, declaration] of [
    ['contacts', 'send_rank', 'INTEGER'],
    ['contacts', 'mail_sender', 'TEXT'],
    ['campaigns', 'template', 'TEXT'],
    ['activity', 'recipient', 'TEXT'],
    ['control', 'weekdays', "TEXT NOT NULL DEFAULT 'Mon,Tue,Wed,Thu,Fri,Sat,Sun'"],
    ['control', 'daily_cap', 'INTEGER NOT NULL DEFAULT 0'],
    ['control', 'attempt_day', "TEXT NOT NULL DEFAULT ''"],
    ['control', 'attempt_count', 'INTEGER NOT NULL DEFAULT 0']
  ]) {
    if (!query(`PRAGMA table_info(${table})`).some(item => item.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${declaration}`);
  }
  run('INSERT OR IGNORE INTO control (id, key) VALUES (1, ?)', randomBytes(32).toString('hex'));
  const key = get('SELECT key FROM control WHERE id = 1').key;
  const addressKey = email => createHmac('sha256', key).update(email).digest('hex');
  const config = (timestamp = now()) => get(`SELECT paused, interval, start, end, last_attempt, hold_until, message, weekdays, daily_cap,
    CASE WHEN attempt_day = ? THEN attempt_count ELSE 0 END AS today_attempts FROM control WHERE id = 1`, localDay.format(timestamp));
  const preference = (name, fallback) => JSON.parse(get('SELECT value FROM preferences WHERE name = ?', name)?.value ?? 'null') ?? fallback;
  const savePreference = (name, value) => run('INSERT OR REPLACE INTO preferences (name,value) VALUES (?,?)', name, JSON.stringify(value));
  const event = (contact, campaign, status, detail, recipient = null) =>
    run('INSERT INTO activity (contact, campaign, status, detail, time, recipient) VALUES (?, ?, ?, ?, ?, ?)',
      contact, campaign, status, detail, now(), recipient);
  const archiveSent = (activity, contact) => run(`INSERT INTO activity_messages (activity, recipient, mail, sender)
    SELECT ?, json_extract(profile, '$.email'), mail, mail_sender FROM contacts
    WHERE id = ? AND json_extract(profile, '$.email') IS NOT NULL AND mail IS NOT NULL`, activity, contact);
  let inTransaction = false;
  function transaction(work) {
    if (inTransaction) return work();
    db.exec('BEGIN IMMEDIATE');
    inTransaction = true;
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    } finally {
      inTransaction = false;
    }
  }
  const classify = (csv, mapping) => scanCsv(csv, email =>
    get('SELECT coalesce(outcome, status) AS status FROM contacts WHERE digest = ?', addressKey(email))?.status, mapping);
  const template = () => preference('template', defaultTemplate);
  function applyTemplateRows(campaign, current, rows, detail) {
    const updated = now();
    run('UPDATE campaigns SET template = ? WHERE id = ?', JSON.stringify(current), campaign);
    const update = db.prepare('UPDATE contacts SET mail = ?, reviewed = NULL, updated = ? WHERE id = ?');
    for (const { id, profile } of rows) {
      update.run(JSON.stringify(renderMail(JSON.parse(profile), current)), updated, id);
    }
    event(null, campaign, 'template', detail);
  }

  return {
    close: () => db.close(),
    inspect: (csv, mapping) => classify(csv, mapping).rows,
    scan: classify,
    config,
    preference,
    savePreference,
    template,
    sample() {
      return JSON.parse(get(`SELECT profile FROM contacts WHERE campaign IS NOT NULL AND profile IS NOT NULL
        ORDER BY id DESC LIMIT 1`)?.profile ?? 'null');
    },
    saveTemplate(input) { savePreference('template', validateTemplate(input)); },
    importCampaign(csv, title, mapping) {
      return transaction(() => {
        const result = classify(csv, mapping);
        if (result.mapping.email < 0) throw new Error('Choose the email column before importing.');
        const rows = result.rows.filter(row => row.status === 'valid');
        if (!rows.length) throw new Error('No eligible contacts to import.');
        const current = validateTemplate(template());
        const campaign = Number(run('INSERT INTO campaigns (title, created, template) VALUES (?, ?, ?)', title, now(), JSON.stringify(current)).lastInsertRowid);
        for (const { contact } of rows) {
          run(`INSERT INTO contacts (digest, campaign, profile, mail, status, updated)
            VALUES (?, ?, ?, ?, 'draft', ?)`, addressKey(contact.email), campaign,
          JSON.stringify(contact), JSON.stringify(renderMail(contact, current)), now());
        }
        savePreference('columns', result.columns.map(({ name, key }) => ({ name, key })));
        savePreference('current_list', campaign);
        event(null, campaign, 'imported', `${rows.length} eligible contact(s) imported for review.`);
        return { campaign, imported: rows.length };
      });
    },
    campaign(id, options) {
      const campaign = get('SELECT id, title, created, approved FROM campaigns WHERE id = ?', id);
      if (!campaign) throw new Error('Campaign was not found.');
      const unpack = row => row ? { ...row, profile: JSON.parse(row.profile), mail: JSON.parse(row.mail) } : null;
      const summary = get(`SELECT count(*) AS total,
        count(CASE WHEN status = 'draft' THEN 1 END) AS eligible,
        count(CASE WHEN status = 'draft' AND reviewed IS NOT NULL THEN 1 END) AS reviewed,
        count(sent) AS accepted, count(CASE WHEN status = 'queued' OR status = 'sending' THEN 1 END) AS waiting,
        count(CASE WHEN status = 'queued' AND outcome IS NULL THEN 1 END) AS queued,
        count(CASE WHEN status = 'failed' THEN 1 END) AS failed, count(CASE WHEN status = 'needs_review' THEN 1 END) AS uncertain
        FROM contacts WHERE campaign = ?`, id);
      if (options) {
        const { person } = options;
        const offset = options.locate && person
          ? Math.floor(get('SELECT count(*) AS n FROM contacts WHERE campaign = ? AND id < ?', id, person).n / 40) * 40
          : options.offset;
        const contacts = query(`SELECT id, status, outcome, reviewed, json_extract(profile, '$.name') name,
          json_extract(profile, '$.company') company, json_extract(profile, '$.email') email
          FROM contacts WHERE campaign = ? ORDER BY id LIMIT 40 OFFSET ?`, id, offset);
        const next = get("SELECT id FROM contacts WHERE campaign = ? AND status = 'draft' AND reviewed IS NULL ORDER BY id LIMIT 1", id)?.id;
        const selected = get(`SELECT id, profile, mail, status, outcome, reviewed, sent, updated
          FROM contacts WHERE campaign = ? AND id = ?`, id, person || contacts[0]?.id || -1);
        return { campaign, contacts, summary, next, offset, selected: unpack(selected) };
      }
      const contacts = query(`SELECT id, profile, mail, status, outcome, reviewed, sent, updated
        FROM contacts WHERE campaign = ? ORDER BY id`, id);
      return { campaign, contacts: contacts.map(unpack), summary };
    },
    applyTemplate(campaign, queued = false) {
      return transaction(() => {
        const list = get('SELECT approved FROM campaigns WHERE id = ?', campaign);
        if (!list || Boolean(list.approved) !== queued) throw new Error(queued
          ? 'Choose an approved list with pending emails.' : 'Only draft campaigns can change their template with this action.');
        if (queued && (!config().paused || get("SELECT id FROM contacts WHERE campaign = ? AND status = 'sending'", campaign))) {
          throw new Error('Pause the queue and let any current send finish before updating queued emails.');
        }
        const current = template();
        const rows = query('SELECT id, profile FROM contacts WHERE campaign = ? AND status = ? AND outcome IS NULL ORDER BY id',
          campaign, queued ? 'queued' : 'draft');
        if (queued && !rows.length) throw new Error('This list has no pending emails to update.');
        applyTemplateRows(campaign, current, rows, queued ? `Saved template applied to ${rows.length} pending emails.`
          : 'Saved template applied. Recipient reviews were reset.');
        return { updated: rows.length, first: rows[0]?.id };
      });
    },
    applyPendingTemplate() {
      return transaction(() => {
        const current = template();
        const rows = query(`SELECT id, campaign, profile FROM contacts
          WHERE campaign IS NOT NULL AND status IN ('draft', 'queued') AND outcome IS NULL ORDER BY campaign, id`);
        const lists = Map.groupBy(rows, row => row.campaign);
        for (const [campaign, pending] of lists) {
          applyTemplateRows(campaign, current, pending, `Saved template applied to ${pending.length} pending emails.`);
        }
        return { updated: rows.length, lists: lists.size };
      });
    },
    editContact(id, input) {
      transaction(() => {
        const row = get(`SELECT c.profile, p.template FROM contacts c JOIN campaigns p ON p.id = c.campaign
          WHERE c.id = ? AND c.status = 'draft' AND p.approved IS NULL`, id);
        if (!row) throw new Error('Only draft recipients can be edited.');
        const profile = JSON.parse(row.profile);
        for (const field of ['name', 'company', 'public_source_url', 'source_date', 'company_website', 'notes']) {
          const value = String(input?.[field] ?? '').trim();
          if (value.length > 2000) throw new Error('Keep fields within 2,000 characters.');
          profile[field] = value;
        }
        if (profile.source_date && !/^\d{4}-\d{2}-\d{2}$/.test(profile.source_date)) throw new Error('Use YYYY-MM-DD for the source date.');
        for (const field of ['public_source_url', 'company_website']) {
          if (!profile[field]) continue;
          let url;
          try { url = new URL(profile[field]); } catch {}
          if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Enter a full HTTP or HTTPS website or source URL.');
        }
        run('UPDATE contacts SET profile = ?, mail = ?, reviewed = NULL, updated = ? WHERE id = ?',
          JSON.stringify(profile), JSON.stringify(renderMail(profile, JSON.parse(row.template) ?? defaultTemplate)), now(), id);
      });
    },
    review(id) {
      const { changes } = run(`UPDATE contacts SET reviewed = ?, updated = ?
        WHERE id = ? AND status = 'draft' AND outcome IS NULL`, now(), now(), id);
      if (!changes) throw new Error('This contact is no longer awaiting review.');
    },
    approve(campaign, approveRemaining = false) {
      transaction(() => {
        if (!get('SELECT id FROM campaigns WHERE id = ? AND approved IS NULL', campaign)) throw new Error('This campaign cannot be approved.');
        const draft = get(`SELECT count(*) AS total, count(reviewed) AS reviewed
          FROM contacts WHERE campaign = ? AND status = 'draft' AND outcome IS NULL`, campaign);
        if (!draft.total || (!approveRemaining && draft.total !== draft.reviewed)) throw new Error('Review all eligible contacts before approval.');
        const timestamp = now();
        run('UPDATE campaigns SET approved = ? WHERE id = ?', timestamp, campaign);
        const contacts = query(`SELECT id FROM contacts WHERE campaign = ? AND status = 'draft' AND outcome IS NULL`, campaign);
        for (let at = contacts.length - 1; at > 0; at--) {
          const pivot = randomInt(at + 1);
          [contacts[at], contacts[pivot]] = [contacts[pivot], contacts[at]];
        }
        for (const [rank, { id }] of contacts.entries()) {
          run("UPDATE contacts SET status = 'queued', updated = ?, send_rank = ? WHERE id = ?", timestamp, rank, id);
          event(id, campaign, 'queued', 'Campaign approved for sending.');
        }
        if (approveRemaining && draft.total !== draft.reviewed) {
          event(null, campaign, 'approved', 'Operator approved the list in one step.');
        }
      });
    },
    schedule({ interval, start, end, weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], daily_cap = 0 }) {
      const validDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
      if (!Array.isArray(weekdays) || !weekdays.length || !weekdays.every(value => validDays.includes(value))) {
        throw new Error('Choose at least one sending day.');
      }
      if (!Number.isInteger(daily_cap) || daily_cap < 0 || daily_cap > 1440) throw new Error('Use a daily limit from 1 to 1,440, or 0 for no extra limit.');
      if (!Number.isInteger(interval) || interval < 1 || interval > 10080 ||
        ![start, end].every(value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) || start === end) {
        throw new Error('Set an interval of 1–10,080 minutes and two different window times.');
      }
      run('UPDATE control SET interval = ?, start = ?, end = ?, weekdays = ?, daily_cap = ? WHERE id = 1',
        interval, start, end, [...new Set(weekdays)].join(','), daily_cap);
      event(null, null, 'schedule', `Every ${interval} min · ${start}–${end} Johannesburg time.`);
    },
    setPaused(paused, detail) {
      run('UPDATE control SET paused = ?, message = ? WHERE id = 1', paused ? 1 : 0, detail);
      event(null, null, paused ? 'paused' : 'resumed', detail);
    },
    play({ csv, title, mapping, template: edits } = {}) {
      return transaction(() => {
        if (edits) this.saveTemplate(edits);
        const imported = csv ? this.importCampaign(csv, title, mapping) : null;
        const campaign = imported?.campaign ?? preference('current_list', 0);
        if (campaign && get(`SELECT id FROM contacts WHERE campaign = ? AND status = 'draft' AND outcome IS NULL LIMIT 1`, campaign)) {
          if (!imported && edits) this.applyTemplate(campaign);
          this.approve(campaign, true);
        }
        const { queued } = get("SELECT count(*) AS queued FROM contacts WHERE status = 'queued' AND outcome IS NULL");
        if (!queued) throw new Error('Upload a list with eligible addresses before pressing Play.');
        this.setPaused(false, 'Queue playing. Attempts follow your saved schedule.');
        savePreference('setup_complete', true);
        return { queued, campaign };
      });
    },
    record(input, outcome) {
      const email = normalizeEmail(input);
      if (!email || !['replied', 'refused', 'subscribed', 'unsubscribed', 'suppressed'].includes(outcome)) throw new Error('Choose a valid email address and outcome.');
      transaction(() => {
        const digest = addressKey(email);
        const row = get('SELECT * FROM contacts WHERE digest = ?', digest);
        const timestamp = now();
        if (outcome === 'subscribed' && !row?.sent) throw new Error('Record a subscription only after a sent invitation and an affirmative reply.');
        if (outcome === 'replied') {
          if (!row?.sent) throw new Error('Record a general reply against a sent invitation.');
          event(row.id, row.campaign, outcome, 'Recorded by the operator.', email);
          return;
        }
        if (row) {
          run(`UPDATE contacts SET outcome = ?, updated = ?, finalized = coalesce(finalized, ?),
            profile = CASE WHEN status IN ('sending', 'needs_review') THEN profile ELSE NULL END,
            mail = CASE WHEN status IN ('sending', 'needs_review') THEN mail ELSE NULL END,
            status = CASE WHEN status IN ('draft', 'queued') THEN 'suppressed' ELSE status END WHERE id = ?`,
          outcome, timestamp, timestamp, row.id);
          event(row.id, row.campaign, outcome, 'Recorded by the operator.', email);
        } else {
          const id = Number(run(`INSERT INTO contacts (digest, status, outcome, updated, finalized)
            VALUES (?, 'suppressed', ?, ?, ?)`, digest, outcome, timestamp, timestamp).lastInsertRowid);
          event(id, null, outcome, 'Recorded by the operator.', email);
        }
      });
    },
    ready(timestamp = now()) {
      const settings = config(timestamp);
      return !settings.paused && nextScheduledAttempt(settings, timestamp) === timestamp &&
        Boolean(get("SELECT id FROM contacts WHERE status = 'queued' AND outcome IS NULL LIMIT 1"));
    },
    claim(sender = null) {
      return transaction(() => {
        if (!this.ready()) return null;
        const row = get(`SELECT c.id, c.campaign, c.profile, c.mail FROM contacts c JOIN campaigns a ON a.id = c.campaign
          WHERE c.status = 'queued' AND c.outcome IS NULL ORDER BY a.approved, a.id, c.send_rank, c.id LIMIT 1`);
        const timestamp = now();
        run("UPDATE contacts SET status = 'sending', updated = ?, mail_sender = ? WHERE id = ?",
          timestamp, sender ? JSON.stringify(sender) : null, row.id);
        const date = localDay.format(timestamp);
        run(`UPDATE control SET last_attempt = ?, attempt_count = CASE WHEN attempt_day = ? THEN attempt_count + 1 ELSE 1 END,
          attempt_day = ? WHERE id = 1`, timestamp, date, date);
        event(row.id, row.campaign, 'sending', 'Send attempt reserved.');
        return { ...row, profile: JSON.parse(row.profile), mail: JSON.parse(row.mail) };
      });
    },
    finish(row, result) {
      transaction(() => {
        const timestamp = now();
        const keep = result.status === 'needs_review';
        const { lastInsertRowid } = event(row.id, row.campaign, result.status, result.detail);
        if (result.status === 'sent') archiveSent(lastInsertRowid, row.id);
        run(`UPDATE contacts SET status = ?, updated = ?, finalized = ?, sent = ?,
          profile = CASE WHEN ? THEN profile ELSE NULL END, mail = CASE WHEN ? THEN mail ELSE NULL END,
          mail_sender = CASE WHEN ? THEN mail_sender ELSE NULL END
          WHERE id = ? AND status = 'sending'`, result.status, timestamp, timestamp, result.status === 'sent' ? timestamp : null,
        Number(keep), Number(keep), Number(keep), row.id);
        if (result.hold) run('UPDATE control SET hold_until = max(hold_until, ?) WHERE id = 1', result.hold);
        if (result.pause) this.setPaused(true, result.detail);
      });
    },
    resolve(id, accepted) {
      transaction(() => {
        const row = get("SELECT id, campaign FROM contacts WHERE id = ? AND status = 'needs_review'", id);
        if (!row) throw new Error('This contact is no longer awaiting delivery review.');
        const status = accepted ? 'sent' : 'failed';
        const { lastInsertRowid } = event(id, row.campaign, status,
          accepted ? 'Operator confirmed the send.' : 'Operator closed the attempt without send confirmation. Address remains excluded.');
        if (accepted) archiveSent(lastInsertRowid, id);
        run('UPDATE contacts SET status = ?, updated = ?, sent = ?, profile = NULL, mail = NULL, mail_sender = NULL WHERE id = ?',
          status, now(), accepted ? now() : null, id);
      });
    },
    recordTest({ recipient, mail, sender, started, status, detail }) {
      transaction(() => {
        const { lastInsertRowid } = event(null, null, `test_${status}`, detail);
        run('INSERT INTO activity_messages (activity, recipient, mail, sender, started) VALUES (?, ?, ?, ?, ?)',
          lastInsertRowid, recipient, JSON.stringify(mail), JSON.stringify(sender), started);
      });
    },
    recover() {
      transaction(() => {
        const legacy = query("SELECT id FROM contacts WHERE status = 'queued' AND send_rank IS NULL");
        for (const { id } of legacy) run('UPDATE contacts SET send_rank = ? WHERE id = ?', randomInt(2147483647), id);
      });
      const rows = query("SELECT id, campaign FROM contacts WHERE status = 'sending'");
      for (const row of rows) {
        this.finish(row, { status: 'needs_review', detail: 'The app stopped during a send. Check Sent Items and provider logs before resolving. No retry was scheduled.' });
      }
      if (!config().paused) this.setPaused(true, 'App restarted. Connect your email provider and resume the queue.');
    },
    purge(timestamp = now()) {
      transaction(() => {
        run(`UPDATE contacts SET profile = NULL, mail = NULL, mail_sender = NULL
          WHERE finalized <= ? AND (profile IS NOT NULL OR mail IS NOT NULL OR mail_sender IS NOT NULL)`, timestamp - 90 * day);
        run('DELETE FROM activity WHERE time <= ?', timestamp - 90 * day);
      });
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    },
    activity(before = Number.MAX_SAFE_INTEGER, filter = 'all', limit = 50) {
      const condition = activityFilters[filter === true ? 'sent' : filter];
      const entries = query(`SELECT a.id, a.contact, a.campaign AS campaignId, a.status, a.detail, a.time, p.title,
        coalesce(a.recipient, m.recipient, json_extract(c.profile, '$.email'),
          CASE WHEN a.status IN (${replyEvents}) THEN (SELECT am.recipient FROM activity previous
            JOIN activity_messages am ON am.activity = previous.id WHERE previous.contact = a.contact AND previous.status = 'sent'
            ORDER BY previous.id DESC LIMIT 1) END) AS email, json_extract(m.mail, '$.subject') AS subject
        FROM activity a LEFT JOIN contacts c ON c.id = a.contact LEFT JOIN campaigns p ON p.id = a.campaign
        LEFT JOIN activity_messages m ON m.activity = a.id
        WHERE a.id < ? ${typeof condition === 'string' ? condition : ''} ORDER BY a.id DESC LIMIT ?`, before, limit + 1);
      const rows = entries.slice(0, limit);
      return { rows, older: entries.length > limit ? rows.at(-1).id : null };
    },
    activityMessage(id) {
      const row = get(`SELECT a.contact, a.campaign, a.status, a.detail, a.time, p.title,
        m.recipient, m.mail, m.sender, m.started FROM activity a
        LEFT JOIN activity_messages m ON m.activity = a.id LEFT JOIN campaigns p ON p.id = a.campaign
        WHERE a.id = ? AND (a.status = 'sent' OR m.activity IS NOT NULL)`, id);
      if (!row) return null;
      const { contact, campaign, started, status, detail, time, mail, sender, ...message } = row;
      const events = contact ? query(`SELECT status, detail, time FROM activity WHERE contact = ? OR
        (campaign = ? AND contact IS NULL AND status IN ('imported', 'template', 'approved')) ORDER BY id`, contact, campaign)
        : [{ status: 'sending', detail: 'Test send requested.', time: started }, { status, detail, time }];
      return { ...message, time, status, mail: JSON.parse(mail), sender: JSON.parse(sender), events };
    },
    dashboard() {
      const campaigns = query(`SELECT a.id, a.title, a.created, a.approved, count(c.id) AS total,
        count(CASE WHEN c.status = 'draft' AND c.reviewed IS NULL THEN 1 END) AS pending,
        count(CASE WHEN c.status IN ('queued', 'sending') THEN 1 END) AS waiting,
        count(c.sent) AS accepted,
        count(CASE WHEN c.status = 'needs_review' THEN 1 END) AS uncertain
        FROM campaigns a LEFT JOIN contacts c ON a.id = c.campaign GROUP BY a.id ORDER BY a.id DESC`);
      const metrics = get(`SELECT count(CASE WHEN status = 'queued' THEN 1 END) AS queued,
        count(sent) AS sent, count(CASE WHEN status = 'needs_review' THEN 1 END) AS needs_review,
        count(CASE WHEN status = 'sending' THEN 1 END) AS sending,
        count(CASE WHEN status = 'failed' THEN 1 END) AS failed,
        count(CASE WHEN outcome IN ('refused', 'unsubscribed') THEN 1 END) AS refused,
        count(CASE WHEN sent >= ? THEN 1 END) AS sent_today,
        (SELECT count(*) FROM activity WHERE status IN (${replyEvents})) AS replies FROM contacts`, midnight(now()));
      const latest = get(`SELECT status, time FROM activity
        WHERE status IN ('queued', 'sending', 'sent', 'needs_review', 'failed', 'refused', 'subscribed')
        ORDER BY id DESC LIMIT 1`);
      const currentList = campaigns.find(item => item.id === preference('current_list', 0)) ?? null;
      const recent = query(`SELECT a.id, a.status, a.time, a.detail, p.title FROM activity a
        LEFT JOIN campaigns p ON p.id = a.campaign
        WHERE a.status != 'queued' ORDER BY a.id DESC LIMIT 4`);
      const timestamp = now();
      const settings = config(timestamp);
      const nextAttempt = !settings.paused && metrics.queued ? nextScheduledAttempt(settings, timestamp) : null;
      const replies = this.activity(undefined, 'replies', 4).rows;
      return { settings, campaigns, metrics, latest, recent, replies, currentList, timestamp, nextAttempt,
        setupComplete: preference('setup_complete', false) };
    }
  };
}
