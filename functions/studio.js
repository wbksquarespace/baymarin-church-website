'use strict';

const { randomUUID } = require('node:crypto');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { STATUS, LOCATIONS, fail, text, email, id, analyze, publishedContent, attachment, publicItem } = require('./studio-model');

const db = () => getFirestore();
const tenant = key => db().collection('studio_tenants').doc(id(key));
const bgmGrant = uid => db().collection('studio_bgm').doc(uid);
const clock = () => new Date().toISOString();
const statusText = key => STATUS[key] || key;
const emailRetentionHours = 22;

function memberData(snapshot) {
  const record = snapshot.data();
  return record?.active === true ? record : null;
}
async function identity(req) {
  const token = /^Bearer ([\w.-]+)$/.exec(req.get('authorization') || '')?.[1];
  if (!token) fail(401, 'Sign in to continue.');
  let user;
  try { user = await getAuth().verifyIdToken(token, true); }
  catch { fail(401, 'Your session has expired. Sign in again.'); }
  if (!user.email_verified) fail(403, 'Verify your email address to continue.');
  return user;
}
async function scope(user, key) {
  const root = tenant(key);
  const [config, grant, bgm] = await Promise.all([
    root.get(), root.collection('members').doc(user.uid).get(), bgmGrant(user.uid).get()
  ]);
  const settings = config.data();
  const member = memberData(grant);
  const operator = Boolean(memberData(bgm));
  if (settings?.active !== true || (!member && !operator)) fail(403, 'You do not have access to this workspace.');
  return { root, key, settings, member, user, operator,
    staff: operator || ['pastor', 'admin'].includes(member?.role) };
}
function requireOperator(context) {
  if (!context.operator) fail(403, 'Blue Group Media approval is required.');
}
function requestAccess(ctx, record) {
  if (!record || (!ctx.staff && record.owner !== ctx.user.uid)) fail(404, 'Request not found.');
}
function shortName(ctx) {
  return ctx.member?.name || ctx.user.name || ctx.user.email;
}
function publicOrigin(settings) {
  const origin = new URL(settings.publicUrl);
  if (origin.protocol !== 'https:' && !(process.env.FUNCTIONS_EMULATOR === 'true' && origin.hostname === '127.0.0.1')) {
    fail(503, 'The website verification URL is unavailable.');
  }
  return origin.origin;
}
function note(tx, ref, ctx, status, message, at = clock()) {
  tx.create(ref.collection('timeline').doc(), {
    actor: ctx?.operator ? 'Blue Group Media' : ctx ? shortName(ctx) : 'Website Studio', status, message, at
  });
}
function queue(tx, root, record, title, description, link, key = randomUUID()) {
  if (record.notify === false) return;
  tx.create(root.collection('outbox').doc(key), {
    studioQueue: true, status: 'pending', at: clock(), to: record.email, greeting: record.name,
    title, description, link, attempts: 0
  });
}
async function reserve(ctx, tx, lane, limit) {
  const day = clock().slice(0, 10);
  const ref = ctx.root.collection('rate_limits').doc(day + '-' + lane + '-' + ctx.user.uid);
  const snapshot = await tx.get(ref);
  const count = snapshot.data()?.count || 0;
  if (count >= limit) fail(429, 'You’ve reached the daily limit for this operation.');
  tx.set(ref, { count: count + 1, expiresAt: new Date(Date.now() + 2 * 86400000) });
}
function lockable(body) {
  if (typeof body !== 'object' || !body || Array.isArray(body)) fail(400, 'Send a valid request.');
  return body;
}
function serialize(snapshot) {
  return snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
}

async function submit(ctx, input) {
  const reqId = id(input.id);
  const ref = ctx.root.collection('requests').doc(reqId);
  const values = analyze(input, ctx.settings.locations || LOCATIONS);
  if (input.files != null && (!Array.isArray(input.files) || input.files.length > 6)) fail(400, 'Attach up to six files.');
  const files = [...new Set((input.files || []).map(id))];
  const emailAddress = email(input.email || ctx.member?.notificationEmail || ctx.user.email);
  // Arbitrary recipient addresses cannot be used to send request details.
  if (![ctx.user.email.toLowerCase(), ctx.member?.notificationEmail].includes(emailAddress)) fail(400, 'Choose an email address verified for your account.');
  return db().runTransaction(async tx => {
    const existing = (await tx.get(ref)).data();
    if (existing) {
      if (existing.owner !== ctx.user.uid) fail(409, 'Choose a new submission ID.');
      return { requestId: reqId };
    }
    const documents = await Promise.all(files.map(file => tx.get(ctx.root.collection('assets').doc(file))));
    documents.forEach(doc => {
      const asset = doc.data();
      if (!asset || (asset.owner !== ctx.user.uid && !ctx.staff && asset.approved !== true)) fail(400, 'One of the attachments is unavailable.');
    });
    await reserve(ctx, tx, 'requests', 30);
    const now = clock();
    const record = {
      ...values, files, id: reqId, owner: ctx.user.uid, name: shortName(ctx), role: ctx.member?.role || 'bgm',
      email: emailAddress, notify: ctx.member?.notify !== false, ministry: ctx.member?.ministry || '',
      createdAt: now, updatedAt: now
    };
    if (record.draft && !ctx.staff) record.draft.ministry = record.ministry;
    tx.create(ref, record);
    note(tx, ref, ctx, 'received', 'Submitted to ' + (record.channel === 'bgm' ? 'Blue Group Media.' : 'Website Studio.'));
    if (values.questions.length) note(tx, ref, null, 'additional', values.questions.join('\n'));
    queue(tx, ctx.root, record, 'We received your website update', 'Your request was added to the review queue. ' +
      (record.questions.length ? 'Open Website Studio to answer a few questions.' : 'We’ll follow up in Website Studio.'),
    publicOrigin(ctx.settings) + '/admin?request=' + reqId, reqId + '-received');
    return { requestId: reqId };
  });
}

async function addComment(ctx, input) {
  const ref = ctx.root.collection('requests').doc(id(input.id));
  const message = text(input.message, 6000, true);
  await db().runTransaction(async tx => {
    const record = (await tx.get(ref)).data();
    requestAccess(ctx, record);
    if (['completed', 'declined'].includes(record.status)) fail(409, 'This request is closed.');
    await reserve(ctx, tx, 'replies', 60);
    const status = record.status === 'additional' && ctx.user.uid === record.owner ? 'reviewing' : record.status;
    note(tx, ref, ctx, status, message);
    tx.update(ref, { status, updatedAt: clock(), questions: status === 'reviewing' ? [] : record.questions });
    if (ctx.staff && ctx.user.uid !== record.owner) queue(tx, ctx.root, record, 'There’s a reply to your website update',
      'Open Website Studio to read and respond.', publicOrigin(ctx.settings) + '/admin?request=' + ref.id);
  });
  return {};
}

async function review(ctx, input) {
  requireOperator(ctx);
  const ref = ctx.root.collection('requests').doc(id(input.id));
  await db().runTransaction(async tx => {
    const record = (await tx.get(ref)).data();
    requestAccess(ctx, record);
    const action = input.action;
    const message = text(input.message, 5000);
    const now = clock();
    const publication = ctx.root.collection('published').doc(ref.id);
    const current = action === 'rollback' ? (await tx.get(publication)).data() : null;
    if (['completed', 'declined'].includes(record.status) && action !== 'rollback') fail(409, 'This request is closed.');
    if (['publishing', 'verifying'].includes(record.status)) fail(409, 'Publishing verification is in progress.');
    let status = action;
    const changes = { updatedAt: now };
    if (action === 'schedule') {
      if (record.channel === 'bgm' && record.type === 'website') fail(400, 'Assign this change for manual development.');
      const content = publishedContent(record, input, now);
      changes.plan = content;
      changes.auditDue = true;
      changes.due = content.publishAt;
      changes.draft = { ...content };
      status = 'scheduled';
    } else if (action === 'rollback') {
      if (!current) fail(409, 'There is no published content to restore.');
      if (record.previousPublication) tx.set(publication, record.previousPublication);
      else tx.delete(publication);
      changes.auditDue = false;
      status = 'approval';
    } else {
      if (!['reviewing', 'preparing', 'additional', 'approval', 'approved', 'development', 'declined'].includes(action)) {
        fail(400, 'Choose a supported review action.');
      }
      changes.auditDue = false;
      if (action === 'additional') changes.questions = [text(input.message, 2500, true)];
      if (input.estimate != null) changes.estimate = text(input.estimate, 200);
    }
    tx.update(ref, { ...changes, status });
    const detail = message || (action === 'schedule' ? 'Approved for ' + changes.due : statusText(status));
    note(tx, ref, ctx, status, detail);
    if (action !== 'rollback') queue(tx, ctx.root, record, statusText(status) + ' · Website update',
      action === 'schedule' ? 'Approved for ' + changes.due + ' UTC. We’ll follow up after the update is verified.' : 'Open Website Studio for the latest details.',
    publicOrigin(ctx.settings) + '/admin?request=' + ref.id);
  });
  return {};
}

async function invite(ctx, input) {
  requireOperator(ctx);
  const address = email(input.email);
  const name = text(input.name, 120, true);
  const role = input.role;
  if (!['pastor', 'admin', 'ministry', 'media'].includes(role)) fail(400, 'Choose a staff role.');
  const auth = getAuth();
  let user;
  try { user = await auth.getUserByEmail(address); }
  catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
    user = await auth.createUser({ email: address, displayName: name, password: randomUUID() + 'aA1!' });
  }
  if (user.disabled) fail(409, 'This Firebase account is disabled.');
  const ref = ctx.root.collection('members').doc(user.uid);
  const link = await auth.generatePasswordResetLink(address, { url: publicOrigin(ctx.settings) + '/admin' });
  await db().runTransaction(async tx => {
    const previous = (await tx.get(ref)).data();
    if (previous?.active) fail(409, 'This account already has access.');
    tx.set(ref, { active: true, name, email: address, role, ministry: text(input.ministry, 100),
      notify: true, invitedAt: clock(), invitedBy: ctx.user.uid });
    queue(tx, ctx.root, { email: address, name }, 'Your Website Studio invitation',
      'Set your password using this link. Then sign into Website Studio and verify your email address.', link);
  });
  return {};
}
async function queueWelcome(ctx) {
  if (!ctx.member?.invitedAt || ctx.member.email !== ctx.user.email?.toLowerCase()) return {};
  const member = ctx.root.collection('members').doc(ctx.user.uid);
  const link = publicOrigin(ctx.settings) + '/admin';
  await db().runTransaction(async tx => {
    const current = memberData(await tx.get(member));
    if (!current?.invitedAt || current.welcomeQueuedAt || current.email !== ctx.user.email?.toLowerCase()) return;
    queue(tx, ctx.root, { email: current.email, name: current.name }, 'Welcome to Website Studio',
      'Your staff access is ready. Sign in to submit an update, follow its progress, or manage your account.', link);
    tx.update(member, { welcomeQueuedAt: clock() });
  });
  return {};
}

async function memberAction(ctx, input) {
  requireOperator(ctx);
  const ref = ctx.root.collection('members').doc(id(input.id));
  await ref.update({ active: input.active === true, accessChangedAt: clock(), accessChangedBy: ctx.user.uid });
  return {};
}

async function getAsset(ctx, assetId) {
  const asset = (await ctx.root.collection('assets').doc(id(assetId)).get()).data();
  if (!asset) fail(404, 'File not found.');
  if (asset.owner !== ctx.user.uid && !ctx.staff && asset.approved !== true) {
    const selected = await ctx.root.collection('requests').where('owner', '==', ctx.user.uid).where('files', 'array-contains', assetId).limit(1).get();
    if (selected.empty) fail(404, 'File not found.');
  }
  return asset;
}
async function saveAsset(ctx, req) {
  const key = id(req.query.file);
  let name;
  try { name = decodeURIComponent(req.get('x-file-name') || ''); } catch { fail(400, 'Invalid file name.'); }
  const metadata = attachment(name, req.get('content-type'), req.rawBody);
  const ref = ctx.root.collection('assets').doc(key);
  const previous = (await ref.get()).data();
  if (previous) {
    if (previous.owner !== ctx.user.uid) fail(409, 'Choose a new file ID.');
    return { id: key };
  }
  await db().runTransaction(tx => reserve(ctx, tx, 'uploads', 30));
  const path = 'studio/' + ctx.key + '/' + key;
  const storage = getStorage().bucket().file(path);
  try {
    await storage.save(req.rawBody, { preconditionOpts: { ifGenerationMatch: 0 }, metadata: {
      contentType: metadata.mime, contentDisposition: 'attachment', cacheControl: 'private, no-store'
    }});
  } catch (error) {
    if (error.code === 412) fail(409, 'This file was already uploaded. Refresh your media library.');
    throw error;
  }
  try {
    await ref.create({ ...metadata, id: key, owner: ctx.user.uid, ministry: ctx.member?.ministry || '',
      approved: false, createdAt: clock(), uploadedBy: shortName(ctx) });
  } catch (error) {
    const [committed] = await Promise.allSettled([ref.get()]);
    if (committed.status === 'fulfilled' && !committed.value.exists) await storage.delete();
    throw error;
  }
  return { id: key };
}

async function publicFeed(key) {
  const root = tenant(key);
  if ((await root.get()).data()?.active !== true) return [];
  const now = clock();
  const snap = await root.collection('published').orderBy('publishAt', 'desc').limit(150).get();
  return snap.docs.map(doc => publicItem({ ...doc.data(), id: doc.id }, now)).filter(Boolean);
}

function studioHandler() {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    try {
      const route = req.path.split('/').filter(Boolean).at(-1);
      const key = typeof req.query.tenant === 'string' ? req.query.tenant : 'baymarin';
      if (route === 'public' && req.method === 'GET') return res.json({ items: await publicFeed(key) });
      const user = await identity(req);
      const ctx = await scope(user, key);
      let result;
      if (req.method === 'GET') {
        const root = ctx.root;
        if (route === 'profile') {
          const options = ctx.operator ? serialize(await db().collection('studio_tenants').where('active', '==', true).limit(100).get()).map(doc => ({ id: doc.id, name: doc.name })) : [];
          const mediaGrant = key === 'baymarin' && (await db().collection('media_publishers').doc(user.uid).get()).data()?.active === true;
          result = { name: shortName(ctx), email: user.email, phone: ctx.member?.phone || '', notify: ctx.member?.notify !== false,
            role: ctx.operator ? 'bgm' : ctx.member.role, locations: ctx.settings.locations || LOCATIONS,
            brand: ctx.settings.name, tenant: ctx.key, options, mediaGrant,
            welcomePending: Boolean(ctx.member?.invitedAt && !ctx.member.welcomeQueuedAt && ctx.member.email === user.email?.toLowerCase()) };
        } else if (route === 'requests') {
          const collection = root.collection('requests');
          const query = ctx.staff ? collection : collection.where('owner', '==', user.uid);
          const rows = serialize(await query.orderBy('createdAt', 'desc').limit(100).get());
          result = { items: rows.map(({ plan, previousPublication, auditDue, due, ...record }) => record) };
        } else if (route === 'request') {
          const ref = root.collection('requests').doc(id(req.query.id));
          const record = (await ref.get()).data();
          requestAccess(ctx, record);
          const { plan, previousPublication, auditDue, due, ...data } = record;
          const [timeline, publication] = await Promise.all([
            ref.collection('timeline').orderBy('at', 'asc').limit(250).get(), root.collection('published').doc(ref.id).get()
          ]);
          const assets = await Promise.all(record.files.map(async key => ({ id: key, name: (await getAsset(ctx, key)).name })));
          result = { ...data, files: assets, timeline: serialize(timeline), current: publicItem(publication.data(), clock()) };
        } else if (route === 'assets') {
          const assets = root.collection('assets');
          const query = ctx.staff ? assets : assets.where('owner', '==', user.uid);
          const [mine, shared] = await Promise.all([
            query.orderBy('createdAt', 'desc').limit(100).get(),
            ctx.staff ? null : assets.where('approved', '==', true).orderBy('createdAt', 'desc').limit(100).get()
          ]);
          result = { items: [...new Map([...serialize(mine), ...(shared ? serialize(shared) : [])].map(asset => [asset.id, asset])).values()] };
        } else if (route === 'file') {
          const key = id(req.query.file);
          const asset = await getAsset(ctx, key);
          const [buffer] = await getStorage().bucket().file('studio/' + ctx.key + '/' + key).download();
          return res.attachment(asset.name).type('application/octet-stream').send(buffer);
        } else if (route === 'members') {
          requireOperator(ctx);
          result = { items: serialize(await root.collection('members').limit(100).get()) };
        } else if (route === 'registrations') {
          if (!ctx.staff) fail(403, 'Staff access is required.');
          result = { items: serialize(await root.collection('registrations').orderBy('createdAt', 'desc').limit(100).get()) };
        } else fail(404, 'Studio endpoint not found.');
      } else if (req.method === 'POST') {
        if (route === 'upload') return res.json(await saveAsset(ctx, req));
        if (!req.is('application/json') || req.rawBody?.length > 40000) fail(415, 'Send a JSON request.');
        const input = lockable(req.body);
        if (route === 'request') result = await submit(ctx, input);
        else if (route === 'comment') result = await addComment(ctx, input);
        else if (route === 'review') result = await review(ctx, input);
        else if (route === 'invite') result = await invite(ctx, input);
        else if (route === 'welcome') result = await queueWelcome(ctx);
        else if (route === 'member') result = await memberAction(ctx, input);
        else if (route === 'approve-asset') {
          requireOperator(ctx);
          await rootAsset(ctx, input.id).update({ approved: input.approved === true, classificationChangedAt: clock(), classificationChangedBy: user.uid });
          result = {};
        } else if (route === 'profile') {
          if (!ctx.member) fail(403, 'An assigned membership is required.');
          await ctx.root.collection('members').doc(user.uid).update({
            name: text(input.name, 120, true), phone: text(input.phone, 60), notify: input.notify !== false
          });
          result = {};
        } else fail(404, 'Studio endpoint not found.');
      } else fail(405, 'Method not allowed.');
      return res.json(result);
    } catch (error) {
      const clientError = typeof error.code === 'number' && error.code >= 400 && error.code < 500;
      if (!clientError) console.error('Studio request failed', error.code || error.name);
      return res.status(clientError ? error.code : 503).json({ message: clientError ? error.message : 'Website Studio is temporarily unavailable.' });
    }
  };
}
function rootAsset(ctx, key) {
  return ctx.root.collection('assets').doc(id(key));
}

async function publishPending(ref, settings, verify) {
  const root = ref.parent.parent;
  const publication = root.collection('published').doc(ref.id);
  await db().runTransaction(async tx => {
    const record = (await tx.get(ref)).data();
    if (!record?.auditDue || record.due > clock() || record.status !== 'scheduled') return;
    const current = await tx.get(publication);
    const now = clock();
    if (record.plan.expiresAt && record.plan.expiresAt <= now) {
      tx.update(ref, { auditDue: false, status: 'declined', updatedAt: now });
      note(tx, ref, null, 'declined', 'The approved content expired before publication.');
      return;
    }
    if (current.exists) tx.create(publication.collection('versions').doc(), { ...current.data(), replacedAt: now });
    tx.set(publication, { ...record.plan, publishedVersion: randomUUID() });
    tx.update(ref, { previousPublication: current.data() || null, status: 'verifying', updatedAt: now });
    note(tx, ref, null, 'publishing', 'Approved content written to the public feed.');
    note(tx, ref, null, 'verifying', 'Checking public availability.');
  });
  const [request, item] = await Promise.all([ref.get(), publication.get()]);
  const record = request.data();
  if (record?.status !== 'verifying' || !item.exists) return;
  const origin = publicOrigin(settings);
  const itemData = item.data();
  const page = itemData.page || (record.type === 'event' ? 'events' : 'home');
  const url = new URL('/', origin);
  if (page !== 'home') url.searchParams.set('page', page);
  url.hash = 'studio-' + ref.id;
  const link = url.href;
  const expired = itemData.expiresAt && itemData.expiresAt <= clock();
  if (!expired && !await verify(origin, root.id, ref.id, itemData)) return;
  await db().runTransaction(async tx => {
    const [latest, stored] = await Promise.all([tx.get(ref), tx.get(publication)]);
    if (latest.data()?.status !== 'verifying' || stored.data()?.publishedVersion !== itemData.publishedVersion) return;
    const now = clock();
    if (itemData.expiresAt && itemData.expiresAt <= now) {
      tx.update(ref, { auditDue: false, status: 'declined', updatedAt: now });
      note(tx, ref, null, 'declined', 'The approved content expired before public availability could be verified.');
      return;
    }
    tx.update(ref, { auditDue: false, status: 'completed', updatedAt: now, publishedLink: link });
    note(tx, ref, null, 'completed', 'Verified on the public website.');
    queue(tx, root, record, 'Your website update is live', 'Your approved update was published and is available on the ' + (settings.name || 'organization') + ' website.', link, ref.id + '-' + itemData.publishedVersion);
  });
}
async function verifyPublic(origin, key, requestId, item) {
  try {
    const url = origin + '/api/studio/public?tenant=' + encodeURIComponent(key);
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(6000) });
    if (!response.ok) return false;
    const body = await response.json();
    return body.items.some(row => row.id === requestId && row.title === item.title && row.description === item.description &&
      row.page === item.page && row.ministry === item.ministry && row.type === item.type && row.registrationUrl === item.registrationUrl && row.start === item.start && row.end === item.end && row.location === item.location);
  } catch (error) {
    console.error('Public verification failed', error.name);
    return false;
  }
}

async function deliverOutbox(ref, send) {
  const lease = randomUUID();
  const record = await db().runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (current?.status !== 'pending' || (current.leaseUntil && current.leaseUntil > clock())) return null;
    if (Date.parse(current.at) + emailRetentionHours * 3600000 < Date.now() || current.attempts >= 8) {
      tx.update(ref, { status: 'failed', leaseUntil: null, failedAt: clock() });
      return null;
    }
    tx.update(ref, { lease, leaseUntil: new Date(Date.now() + 300_000).toISOString(), attempts: FieldValue.increment(1) });
    return current;
  });
  if (!record) return;
  const sent = await send(record, 'studio-' + ref.parent.parent.id + '-' + ref.id);
  await db().runTransaction(async tx => {
    const latest = (await tx.get(ref)).data();
    if (latest?.lease !== lease) return;
    tx.update(ref, { status: sent ? 'sent' : 'pending', sentAt: sent ? clock() : null,
      leaseUntil: sent ? null : new Date(Date.now() + Math.min(60, 2 ** record.attempts) * 60000).toISOString() });
  });
}
async function processStudio(send, verify = verifyPublic) {
  const roots = await db().collection('studio_tenants').where('active', '==', true).get();
  for (const root of roots.docs) {
    const ready = await root.ref.collection('requests').where('auditDue', '==', true).where('due', '<=', clock()).orderBy('due').limit(30).get();
    const published = await Promise.allSettled(ready.docs.map(doc => publishPending(doc.ref, root.data(), verify)));
    for (const result of published) if (result.status === 'rejected') console.error('Studio publishing error', result.reason?.message);
    const mail = await root.ref.collection('outbox').where('status', '==', 'pending').orderBy('at').limit(50).get();
    const sent = await Promise.allSettled(mail.docs.map(doc => deliverOutbox(doc.ref, (record, identifier) =>
      send({ ...record, brand: root.data().name || 'Website Studio' }, identifier))));
    for (const result of sent) if (result.status === 'rejected') console.error('Studio notification error', result.reason?.message);
  }
}

module.exports = { studioHandler, processStudio };
