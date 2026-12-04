'use strict';

const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const { analyze, LOCATIONS } = require('./studio-model');

const gmailApi = 'https://gmail.googleapis.com/gmail/v1/users/me';
const sensitive = /\b(?:quickbooks|donation|giving|payroll|banking|complaint|legal|lawsuit|pastoral|counseling|confidential|abuse|invoice|financial|tax return)\b/i;
const automation = /(?:mailer-daemon|postmaster|no[-_]?reply|auto[-_]?reply)/i;

function parseGmail(message) {
  const payload = message.payload || {};
  const headers = new Map((payload.headers || []).map(header => [header.name.toLowerCase(), header.value]));
  const from = headers.get('from') || '';
  const address = (/<([^<>]+)>$/.exec(from)?.[1] || from).trim().toLowerCase();
  const subject = (headers.get('subject') || '').trim().slice(0, 180);
  const auto = headers.get('auto-submitted');
  if (!/^[\w.!#$%&'*+/=?^\x60{|}~-]+@[\w.-]+\.[a-z]{2,}$/i.test(address) ||
      automation.test(address) || (auto && auto.toLowerCase() !== 'no') || headers.has('list-id') ||
      /^(bulk|list|junk)$/i.test(headers.get('precedence') || '') || !subject) return null;
  const plain = [];
  const attachments = [];
  function collect(part, depth = 0) {
    if (depth > 7) return;
    if (part.filename) attachments.push(String(part.filename).slice(0, 120));
    else if (part.mimeType === 'text/plain' && part.body?.data?.length < 40000) {
      plain.push(Buffer.from(part.body.data, 'base64url').toString('utf8'));
    }
    for (const child of (part.parts || []).slice(0, 50)) collect(child, depth + 1);
  }
  collect(payload);
  const body = plain.join('\n').split(/\n(?:On .{1,250} wrote:|>)/)[0].trim().slice(0, 5000);
  if (!body || sensitive.test(subject + '\n' + body)) return null;
  return { address, subject, body, attachments: attachments.slice(0, 10), thread: message.threadId };
}

async function gmailToken(credentials) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: credentials.clientId, client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken, grant_type: 'refresh_token' }),
    signal: AbortSignal.timeout(10000), redirect: 'error'
  });
  if (!response.ok) throw new Error('Google Workspace authentication failed (' + response.status + ').');
  return (await response.json()).access_token;
}
async function readGmail(clientToken, path) {
  const response = await fetch(gmailApi + path, { headers: { Authorization: 'Bearer ' + clientToken },
    signal: AbortSignal.timeout(10000), redirect: 'error' });
  if (!response.ok) throw new Error('Google Workspace inbox read failed (' + response.status + ').');
  return response.json();
}
async function importMail(root, settings, providerRecord) {
  const record = parseGmail(providerRecord);
  if (!record) return;
  let user;
  try { user = await getAuth().getUserByEmail(record.address); }
  catch (error) { if (error.code === 'auth/user-not-found') return; throw error; }
  if (!user.emailVerified || user.disabled) return;
  const member = (await root.collection('members').doc(user.uid).get()).data();
  if (member?.active !== true) return;
  const imported = root.collection('inbox_imports').doc(providerRecord.id);
  const thread = root.collection('inbox_threads').doc(providerRecord.threadId + '-' + user.uid);
  const store = getFirestore();
  await store.runTransaction(async tx => {
    const [previous, threadDoc] = await Promise.all([tx.get(imported), tx.get(thread)]);
    if (previous.exists) return;
    const existingId = threadDoc.data()?.requestId;
    const ref = existingId ? root.collection('requests').doc(existingId) : root.collection('requests').doc('gmail-' + providerRecord.id);
    const existing = (await tx.get(ref)).data();
    const at = new Date().toISOString();
    const message = record.body + (record.attachments.length ? '\n\nAttachments in Gmail: ' + record.attachments.join(', ') : '');
    if (existing?.owner === user.uid) {
      tx.create(ref.collection('timeline').doc(), { actor: member.name || record.address, at, status: existing.status, message });
      tx.update(ref, { updatedAt: at });
    } else if (!existing) {
      const location = (settings.locations || LOCATIONS).at(-1);
      const intake = analyze({ channel: 'bgm', details: record.subject + '\n' + message, location }, settings.locations);
      tx.create(ref, { ...intake, id: ref.id, source: 'gmail', inboxMode: settings.inboxMode || 'manual',
        name: member.name || record.address, role: member.role, email: record.address, owner: user.uid,
        ministry: member.ministry || '', files: [], notify: member.notify !== false, createdAt: at, updatedAt: at });
      tx.set(thread, { requestId: ref.id, owner: user.uid });
      tx.create(ref.collection('timeline').doc(), { actor: 'Google Workspace', status: 'received', at, message: 'Imported from the approved website intake label.' });
      if (member.notify !== false && settings.inboxMode === 'acknowledge') {
        tx.create(root.collection('outbox').doc('gmail-' + providerRecord.id), {
          status: 'pending', to: record.address, title: 'We received your website email', greeting: member.name || record.address,
          description: 'Your website request was added to the review queue. A member of Blue Group Media will follow up.',
          link: new URL('/admin?request=' + ref.id, settings.publicUrl).href, at, attempts: 0
        });
      }
    }
    tx.create(imported, { at });
  });
}
async function syncInbox(credentials) {
  if (!credentials.clientId || !credentials.clientSecret || !credentials.refreshToken) throw new Error('Google Workspace intake credentials are required.');
  const store = getFirestore();
  const root = store.doc('studio_tenants/baymarin');
  const settings = (await root.get()).data();
  if (!settings?.active || !settings.inboxEnabled || !/^Label_\d+$/.test(settings.inboxLabel || '')) return 0;
  const token = await gmailToken(credentials);
  const params = new URLSearchParams({ labelIds: settings.inboxLabel, maxResults: '50', q: 'newer_than:30d' });
  let pageToken;
  let count = 0;
  for (let page = 0; page < 4; page++) {
    if (pageToken) params.set('pageToken', pageToken);
    const result = await readGmail(token, '/messages?' + params);
    for (const reference of result.messages || []) {
      if (!/^[a-f\d]+$/i.test(reference.id)) continue;
      if ((await root.collection('inbox_imports').doc(reference.id).get()).exists) continue;
      const record = await readGmail(token, '/messages/' + reference.id + '?format=full');
      if (record.labelIds?.includes(settings.inboxLabel)) {
        await importMail(root, settings, record);
        count++;
      }
    }
    if (!result.nextPageToken) break;
    pageToken = result.nextPageToken;
  }
  return count;
}

module.exports = { parseGmail, syncInbox };
