export const contactFields = ['name', 'email', 'company', 'public_source_url', 'source_date', 'company_website', 'notes'];
const aliases = {
  name: ['name', 'full name', 'contact name', 'contact person', 'person', 'first name', 'first'],
  email: ['email', 'email address', 'e mail', 'business email', 'work email', 'company email', 'contact email', 'email 1', 'email 1 value', 'mail'],
  company: ['company', 'company name', 'business', 'business name', 'organisation', 'organisation name', 'organization', 'organization name', 'employer'],
  public_source_url: ['public source url', 'source url', 'source link', 'public source', 'listing url', 'directory url'],
  source_date: ['source date', 'date found', 'date accessed', 'accessed'],
  company_website: ['company website', 'website', 'web site', 'website url', 'business website'],
  notes: ['notes', 'note', 'comments', 'description']
};

export function normalizeEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  const [local, domain] = email.split('@');
  if (email.length <= 254 && local?.length <= 64 && /^[a-z0-9!#$%&'*+\/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+\/=?^_`{|}~-]+)*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(email)) {
    return email;
  }
  return '';
}

function csvRecords(csv, delimiter) {
  const records = [];
  let row = [];
  let field = '';
  let mode = 'start';
  let line = 1;
  let rowLine = 1;
  const finishField = () => {
    row.push(field);
    field = '';
    mode = 'start';
  };
  const finishRow = () => {
    finishField();
    if (row.some(value => value.trim())) records.push({ line: rowLine, cells: row });
    row = [];
    rowLine = line;
  };
  for (const char of csv.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')) {
    if (char === '\n') line++;
    if (mode === 'quoted') {
      if (char === '"') mode = 'closed';
      else field += char;
    } else if (char === delimiter) {
      finishField();
    } else if (char === '\n') {
      finishRow();
    } else if (char === '"' && mode === 'closed') {
      field += '"';
      mode = 'quoted';
    } else if (char === '"' && mode === 'start') {
      mode = 'quoted';
    } else {
      if (char === '"' || mode === 'closed') throw new Error(`Malformed CSV on line ${line}.`);
      field += char;
      mode = 'plain';
    }
  }
  if (mode === 'quoted') throw new Error(`Unclosed quoted field on line ${rowLine}.`);
  finishRow();
  return records;
}

const keyFor = value => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const emptyMarkers = /^(?:n\/?a|none|null|unknown|[-–—]+)$/i;
const tidy = value => emptyMarkers.test(value.trim()) ? '' : value.trim();

export function scanCsv(csv, alreadyKnown, overrides = {}) {
  const headerLine = csv.trimStart().split(/\r?\n/, 1)[0].replace(/"(?:[^"]|"")*"/g, '');
  const separators = [',', ';', '\t'];
  const weight = char => headerLine.split(char).length;
  const delimiter = separators.sort((a, b) => weight(b) - weight(a))[0];
  const [header, ...rows] = csvRecords(csv, delimiter);
  if (!header || !rows.length) throw new Error('Include a header and at least one contact row.');
  const keys = new Set();
  const columns = header.cells.map((value, index) => {
    const name = value.trim() || `Column ${index + 1}`;
    const base = keyFor(name).slice(0, 70) || 'column';
    let key = base;
    for (let suffix = 2; keys.has(key); suffix++) key = `${base}_${suffix}`;
    keys.add(key);
    return { index, name, key };
  });
  const mapping = {};
  for (const field of contactFields) {
    const override = overrides?.[field];
    mapping[field] = Number.isInteger(override) && override >= -1 && override < columns.length
      ? override
      : columns.find(col => aliases[field].some(alias => keyFor(alias) === keyFor(col.name)))?.index ?? -1;
  }
  if (mapping.email === -1 && overrides?.email !== -1) {
    const sample = rows.slice(0, 40);
    const candidates = columns.filter(({ index }) => {
      const values = sample.map(row => row.cells[index]?.trim()).filter(Boolean);
      return values.length && values.filter(normalizeEmail).length / values.length > .75;
    });
    if (candidates.length === 1) mapping.email = candidates[0].index;
  }
  const seen = new Set();
  const results = rows.map(({ line, cells }) => {
    const contact = Object.fromEntries(contactFields.map(key => [key, tidy(cells[mapping[key]] ?? '')]));
    contact.custom = Object.fromEntries(columns.map(({ key, index }) => [key, tidy(cells[index] ?? '').slice(0, 2000)]));
    contact.email = normalizeEmail(contact.email) || contact.email;
    const errors = [];
    const warnings = [];
    if (cells.slice(columns.length).some(value => value.trim())) errors.push('This row has values beyond the last header.');
    if (!normalizeEmail(contact.email)) errors.push(contact.email ? 'Email address is invalid.' : 'No email address.');
    for (const key of ['public_source_url', 'company_website']) {
      if (!contact[key]) continue;
      try {
        const raw = contact[key];
        const url = new URL(!raw.includes('://') && /^[\w-]+(?:\.[\w-]+)+/.test(raw) ? 'https://' + raw : raw);
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error();
        contact[key] = url.href;
      } catch {
        warnings.push(`Skipped invalid ${key.replaceAll('_', ' ')}.`);
        contact[key] = '';
      }
    }
    if (contact.source_date) {
      const date = new Date(contact.source_date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(contact.source_date) || Number.isNaN(date.getTime()) ||
        date.toISOString().slice(0, 10) !== contact.source_date) {
        warnings.push('Unrecognized source date. Use YYYY-MM-DD.');
        contact.source_date = '';
      }
    }
    if (contactFields.some(key => contact[key].length > 2000)) errors.push('Mapped fields must be within 2,000 characters.');
    if (errors.length) return { line, contact, status: 'invalid', detail: errors.join(' ') };
    if (seen.has(contact.email)) return { line, contact, status: 'duplicate', detail: 'Repeated in this file.' };
    seen.add(contact.email);
    const known = alreadyKnown(contact.email);
    if (known) return { line, contact, status: 'known', detail: `Already on record (${known.replaceAll('_', ' ')}).` };
    if (!contact.public_source_url) warnings.push('No source URL.');
    if (!contact.name) warnings.push(contact.company ? 'Uses company name in the default greeting.' : 'Uses the generic default greeting.');
    return { line, contact, status: 'valid', detail: warnings.join(' ') };
  });
  return { rows: results, columns, mapping };
}

export function inspectCsv(csv, alreadyKnown) {
  return scanCsv(csv, alreadyKnown).rows;
}

const clean = value => String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();

export const generatedFields = {
  greeting_by_name: { label: 'Greeting when a name is available', text: 'Dear {{name}},', fields: ['name'] },
  greeting_by_company: { label: 'Greeting when only the company is available', text: 'Dear {{company}} team,', fields: ['company'] },
  greeting_default: { label: 'Greeting when neither is available', text: 'To whom it may concern,', fields: [] },
  source_with_link: { label: 'Source details with a link', text: 'We found {{source_information | "your contact details"}} at {{source_reference}}.', fields: ['source_information', 'source_reference', 'public_source_url', 'source_date_note'] },
  source_without_link: { label: 'Source details without a link', text: 'Our contact record includes {{source_information | "your business contact details"}} as found in public sources', fields: ['source_information'] },
  source_date_format: { label: 'Source date wording', text: '(accessed {{source_date}})', fields: ['source_date'] },
  website_line: { label: 'Website line', text: 'You can find more about us at {{sender_website}}.', fields: ['sender_website'] }
};

export const defaultTemplate = Object.freeze({
  subject: '',
  heading: '',
  body: '',
  sender_name: '',
  sender_address: '',
  sender_location: '',
  sender_website: '',
  logo_url: '',
  logo_alt: '',
  second_image_url: '',
  second_image_alt: '',
  ...Object.fromEntries(Object.entries(generatedFields).map(([key, { text }]) => [key, text]))
});
export const templateFields = [...contactFields, 'greeting', 'source_details', 'sender_name', 'sender_address',
  'sender_location', 'sender_website', 'sender_site_line'];

function merge(text, values, allowed = templateFields) {
  const token = /"(?:[^"\\]|\\.)*"|[a-z0-9_.]+/iy;
  const replace = expression => {
    const choices = [];
    let at = 0;
    for (;;) {
      at += expression.slice(at).match(/^\s*/)[0].length;
      token.lastIndex = at;
      const match = token.exec(expression);
      if (!match) throw new Error(`Invalid field or fallback in {{${expression}}}.`);
      const key = match[0];
      if (key.startsWith('"')) {
        try { choices.push(JSON.parse(key)); } catch { throw new Error(`Invalid quoted fallback in {{${expression}}}.`); }
      } else if (allowed.includes(key) || /^csv\.[a-z0-9_]+$/.test(key)) {
        choices.push(Object.hasOwn(values, key) ? values[key] : '');
      } else {
        throw new Error(`Unknown template field "${key}".`);
      }
      at = token.lastIndex + expression.slice(token.lastIndex).match(/^\s*/)[0].length;
      if (at >= expression.length) break;
      if (expression[at++] !== '|') throw new Error(`Separate choices with | in {{${expression}}}.`);
    }
    return choices.find(value => value.trim())?.trim() ?? '';
  };
  if (/\{\{|\}\}/.test(text.replace(/\{\{([^{}]*)\}\}/g, ''))) throw new Error('Close every template field with two braces.');
  return text.replace(/\{\{([^{}]*)\}\}/g, (_, expression) => replace(expression));
}

export function validateTemplate(input) {
  const template = {};
  for (const [key, limit] of Object.entries({ subject: 200, body: Infinity, sender_name: 120, sender_address: 200, sender_location: 120,
    sender_website: 350, heading: 160, logo_url: 1500, logo_alt: 120, second_image_url: 1500, second_image_alt: 120 })) {
    template[key] = String(input?.[key] ?? '').trim();
    if (template[key].length > limit) throw new Error(`Keep ${key.replaceAll('_', ' ')} within ${limit} characters.`);
  }
  for (const [key, { text, fields }] of Object.entries(generatedFields)) {
    template[key] = clean(input?.[key] ?? text);
    if (template[key].length > 500) throw new Error('Keep each generated phrase within 500 characters.');
    merge(template[key], {}, fields);
  }
  for (const field of ['logo_url', 'second_image_url']) {
    if (template[field] && !imageSource(template[field])) throw new Error('Use a public HTTPS image link.');
  }
  if (!template.subject || !template.body || !template.sender_name) throw new Error('A subject, message, and sender name are required.');
  if (template.sender_website) {
    let website;
    try { website = new URL(template.sender_website); } catch {}
    if (website?.protocol !== 'https:' && website?.protocol !== 'http:') throw new Error('Enter a website beginning with https:// or http://.');
  }
  renderMail({}, template);
  return template;
}

export function renderMail(contact, template = defaultTemplate) {
  const name = clean(contact.name);
  const company = clean(contact.company);
  const source = clean(contact.public_source_url);
  const date = clean(contact.source_date);
  const info = [
    name && 'your name', contact.email && 'this email address', company && `your company name (${company})`
  ].filter(Boolean);
  const values = Object.fromEntries(contactFields.map(key => [key, clean(contact[key])]));
  for (const [key, value] of Object.entries(contact.custom ?? {})) values['csv.' + key] = clean(value);
  Object.assign(values, {
    sender_name: clean(template.sender_name), sender_address: clean(template.sender_address), sender_location: clean(template.sender_location),
    sender_website: clean(template.sender_website), source_information: new Intl.ListFormat('en-ZA').format(info)
  });
  const phrase = key => merge(template[key] ?? generatedFields[key].text, values, generatedFields[key].fields).trim();
  values.source_date_note = date ? phrase('source_date_format') : '';
  values.source_reference = [source, values.source_date_note].filter(Boolean).join(' ');
  values.greeting = phrase(name ? 'greeting_by_name' : company ? 'greeting_by_company' : 'greeting_default');
  values.source_details = phrase(source ? 'source_with_link' : 'source_without_link');
  values.sender_site_line = values.sender_website ? phrase('website_line') : '';
  const subject = clean(merge(template.subject, values)) || `A message from ${values.sender_name}`;
  const body = merge(template.body, values).trim();
  if (!body) throw new Error('Add message text or a fallback so an email never renders empty.');
  const heading = clean(merge(template.heading ?? '', values));
  return { subject: subject.slice(0, 200), body, html: mailHtml(template, heading || subject, body) };
}

function webUrl(input, httpsOnly = false) {
  try {
    const url = new URL(input);
    if ((url.protocol === 'https:' || (!httpsOnly && url.protocol === 'http:')) && !url.username && !url.password) return url.href;
  } catch {}
}

const htmlText = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const imageSource = source => webUrl(source, true);

function mailHtml(template, heading, body) {
  const logo = (source, alt, width, right = false) => {
    const url = imageSource(source);
    return url ? `<img src="${htmlText(url)}" alt="${htmlText(alt)}" width="${width}" style="display:block;width:100%;max-width:${width}px;height:auto;border:0;${right ? 'margin-left:auto' : ''}" referrerpolicy="no-referrer">` : '';
  };
  const primaryLogo = logo(template.logo_url, template.logo_alt || template.sender_name, 106);
  const secondaryLogo = logo(template.second_image_url, template.second_image_alt, 190, true);
  const senderName = `<span style="color:#1b648c;font:bold 13px/1.35 Arial,sans-serif">${htmlText(template.sender_name)}</span>`;
  const emphasis = /\b(?:SUBSCRIBE|NO THANKS|UNSUBSCRIBE)\b/g;
  const copy = body.split(/\n\s*\n/).map(paragraph => {
    const contents = paragraph.split(/(https?:\/\/[^\s<>]+)/gi).map((part, index) => {
      if (!(index % 2)) return htmlText(part).replace(emphasis, '<strong>$&</strong>')
        .replace(/^Legal info:/, '<strong>$&</strong>').replace(/\r?\n/g, '<br>');
      const address = part.replace(/[.,;!?]+$/, '').replace(/\)$/, match => part.includes('(') ? match : '');
      const href = webUrl(address);
      return href ? `<a href="${htmlText(href)}" style="color:#155b88">${htmlText(address)}</a>${htmlText(part.slice(address.length))}` : htmlText(part);
    }).join('');
    if (/^Legal info:/.test(paragraph)) {
      return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 19px"><tr>
<td style="padding:14px 17px;background:#f3f6f9;border-left:3px solid #a8c6db;color:#425465;font:14px/1.6 Arial,sans-serif;overflow-wrap:anywhere">${contents}</td>
</tr></table>`;
    }
    return `<p style="margin:0 0 16px">${contents}</p>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${htmlText(heading)}</title></head>
<body style="margin:0;background:#f0f4f7;color:#253747;font:16px/1.6 Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f0f4f7"><tr><td align="center" style="padding:18px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border:1px solid #dce5eb">
<tr><td style="padding:24px 26px 21px;background:#f8fbfd;border-top:4px solid #176f9d;border-bottom:1px solid #dce5eb">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="table-layout:fixed"><tr>
<td width="40%" align="left" style="vertical-align:middle;padding-right:12px">${primaryLogo || senderName}</td>
<td width="60%" align="right" style="vertical-align:middle">${secondaryLogo}</td>
</tr></table>
<h1 style="margin:14px 0 0;color:#132f45;font:bold 30px/1.2 Arial,sans-serif;overflow-wrap:anywhere">${htmlText(heading)}</h1>
</td></tr>
<tr><td style="padding:22px 26px 10px;font:16px/1.6 Arial,sans-serif;color:#253747;overflow-wrap:anywhere">${copy}</td></tr>
</table></td></tr></table></body></html>`;
}
