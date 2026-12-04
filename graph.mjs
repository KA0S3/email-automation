import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const token = () => randomBytes(32).toString('base64url');
const scope = 'https://graph.microsoft.com/Mail.Send offline_access';
const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function microsoftConnection({ tenant, client, redirect }) {
  const configured = guid.test(tenant ?? '') && guid.test(client ?? '');
  const authority = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`;
  let pending;
  let session;
  let generation = 0;

  async function exchange(params) {
    const res = await fetch(`${authority}/token`, {
      method: 'POST', body: new URLSearchParams({ client_id: client, scope, ...params }),
      signal: AbortSignal.timeout(15000), redirect: 'error'
    });
    if (!res.ok) throw new Error(`Microsoft token request failed (HTTP ${res.status}). Check the app registration or reconnect.`);
    const body = await res.json();
    if (!body.access_token) throw new Error('Microsoft returned no access token.');
    return { access: body.access_token, refresh: body.refresh_token, expires: Date.now() + Number(body.expires_in) * 1000 };
  }

  return {
    configured,
    get connected() { return Boolean(session); },
    disconnect() {
      generation++;
      pending = undefined;
      session = undefined;
    },
    start() {
      if (!configured) throw new Error('Configure the Microsoft tenant and application IDs first.');
      this.disconnect();
      const verifier = token();
      const state = token();
      pending = { verifier, state, expires: Date.now() + 600000 };
      const params = new URLSearchParams({
        client_id: client, response_type: 'code', response_mode: 'query', redirect_uri: redirect, scope,
        state, code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256', prompt: 'select_account'
      });
      return `${authority}/authorize?${params}`;
    },
    async finish(params) {
      const state = params.get('state') ?? '';
      if (!pending || pending.expires < Date.now() || Buffer.byteLength(state) !== pending.state.length ||
        !timingSafeEqual(Buffer.from(state), Buffer.from(pending.state))) throw new Error('Sign-in expired or did not match. Start again.');
      const { verifier } = pending;
      const current = generation;
      pending = undefined;
      if (!params.get('code')) throw new Error('Microsoft did not authorize the mailbox connection.');
      const tokens = await exchange({
        grant_type: 'authorization_code', code: params.get('code'), code_verifier: verifier, redirect_uri: redirect
      });
      if (generation !== current) throw new Error('A newer sign-in was started.');
      session = tokens;
    },
    async token() {
      if (!session) throw new Error('Connect Microsoft 365 to continue.');
      if (session.expires > Date.now() + 60000) return session.access;
      const previous = session;
      try {
        if (!previous.refresh) throw new Error('Microsoft sign-in expired. Reconnect to continue.');
        const next = await exchange({ grant_type: 'refresh_token', refresh_token: previous.refresh });
        if (session !== previous) throw new Error('Microsoft connection changed. Resume with the intended mailbox.');
        session = { ...next, refresh: next.refresh || previous.refresh };
        return session.access;
      } catch (error) {
        if (session === previous) this.disconnect();
        throw error;
      }
    }
  };
}

export async function sendGraph(access, email, mail) {
  try {
    const { html } = mail;
    const response = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
      method: 'POST',
      headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: {
        subject: mail.subject,
        body: html ? { contentType: 'HTML', content: html } : { contentType: 'Text', content: mail.body },
        toRecipients: [{ emailAddress: { address: email } }]
      } }),
      redirect: 'error',
      signal: AbortSignal.timeout(30000)
    });
    if (response.status === 202) return { status: 'sent', detail: 'Accepted by Microsoft Graph (HTTP 202).' };
    const requestId = response.headers.get('request-id');
    const detail = `Microsoft Graph HTTP ${response.status}${requestId ? ` · Request ${requestId}` : ''}.`;
    const status = [400, 401, 403, 404, 413, 415, 422, 429].includes(response.status) ? 'failed' : 'needs_review';
    const pause = [401, 403, 429, 503].includes(response.status);
    const retryAfter = response.headers.get('retry-after');
    const delay = retryAfter && (/^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now());
    await response.body?.cancel().catch(() => {});
    return { status, detail, pause, hold: delay > 0 ? Date.now() + delay : 0 };
  } catch {
    return { status: 'needs_review', detail: 'The connection ended before Microsoft confirmed acceptance. Check Sent Items and the provider logs. No retry was scheduled.' };
  }
}
