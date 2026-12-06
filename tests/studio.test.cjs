'use strict';
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');

process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8180';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
process.env.FIREBASE_STORAGE_EMULATOR_HOST = '127.0.0.1:9199';
process.env.FUNCTIONS_EMULATOR = 'true';
const firebaseRequire = require('node:module').createRequire(require.resolve('../functions/package.json'));
const { initializeApp } = firebaseRequire('firebase-admin/app');
const { getAuth } = firebaseRequire('firebase-admin/auth');
const { getFirestore } = firebaseRequire('firebase-admin/firestore');
const { processStudio } = require('../functions/studio');
const origin = 'http://127.0.0.1:5000';
const projectId = 'demo-baymarin';
const key = 'tenant-' + randomUUID();
const password = 'local-tests-only-5!';
let ministry, outsider, operator, unverified;
let workspace;
initializeApp({ projectId });
const app = getFirestore();

async function account(name, verified = true) {
  const email = name.toLowerCase().replace(/[^a-z]+/g, '-') + '_' + randomUUID() + '@example.test';
  const user = await getAuth().createUser({ email, password, emailVerified: verified, displayName: name });
  const response = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true })
  });
  assert.equal(response.status, 200);
  return { uid: user.uid, email, token: (await response.json()).idToken };
}
async function api(route, user, options = {}) {
  const { data, file, query = {}, tenant = key } = options;
  const params = new URLSearchParams({ tenant, ...query });
  const headers = {};
  if (user) headers.Authorization = 'Bearer ' + user.token;
  if (data) headers['Content-Type'] = 'application/json';
  if (file) {
    headers['Content-Type'] = 'application/pdf';
    headers['X-File-Name'] = 'ministry.pdf';
  }
  const response = await fetch(origin + '/api/studio/' + route + '?' + params, {
    method: data || file ? 'POST' : 'GET', headers, body: file || (data && JSON.stringify(data))
  });
  return response;
}
async function expect(response, code) {
  const body = await response.text();
  assert.equal(response.status, code, body);
  return JSON.parse(body);
}
before(async () => {
  [ministry, outsider, operator, unverified] = await Promise.all([
    account('Ministry Leader'), account('Other Tenant'), account('BGM Operator'), account('Unverified', false)
  ]);
  workspace = app.doc('studio_tenants/' + key);
  const other = app.doc('studio_tenants/other-' + randomUUID());
  await Promise.all([
    workspace.set({ active: true, name: 'BayMarin Test', publicUrl: origin }),
    other.set({ active: true, name: 'Other Site', publicUrl: origin }),
    workspace.collection('members').doc(ministry.uid).set({ active: true, name: 'Test Leader', role: 'ministry', ministry: 'Youth', email: ministry.email }),
    other.collection('members').doc(outsider.uid).set({ active: true, role: 'ministry', email: outsider.email }),
    workspace.collection('members').doc(unverified.uid).set({ active: true, role: 'ministry', email: unverified.email }),
    app.doc('studio_bgm/' + operator.uid).set({ active: true })
  ]);
});

test('auth, tenant isolation, and private route headers', async () => {
  await expect(await api('profile'), 401);
  await expect(await api('profile', outsider), 403);
  await expect(await api('profile', unverified), 403);
  assert.equal((await expect(await api('profile', ministry), 200)).name, 'Test Leader');
  assert.equal((await expect(await api('profile', operator), 200)).role, 'bgm');
  const shell = await fetch(origin + '/updates');
  assert.match(shell.headers.get('x-robots-tag'), /noindex/);
  assert.match(await shell.text(), /BayMarin Website Studio/);
});
test('upload validation, attachment access, clarification, approval, verification, delivery, and rollback', async () => {
  const file = randomUUID();
  await expect(await api('upload', ministry, { query: { file }, file: Buffer.from('not a PDF') }), 400);
  await expect(await api('upload', ministry, { query: { file }, file: Buffer.from('%PDF-1.4 test file') }), 200);
  const authorizedFile = await api('file', ministry, { query: { file } });
  assert.equal(authorizedFile.status, 200);
  assert.match(authorizedFile.headers.get('content-disposition'), /attachment/);
  assert.match(await authorizedFile.text(), /%PDF/);
  await expect(await api('file', outsider, { query: { file } }), 403);
  const reqId = randomUUID();
  const data = { id: reqId, type: 'event', details: 'Add a ministry event.', location: 'Children and Youth',
    email: ministry.email, files: [file], proposal: { title: 'Youth gathering' } };
  await expect(await api('request', ministry, { data: { ...data, email: outsider.email } }), 400);
  const response = await expect(await api('request', ministry, { data }), 200);
  assert.equal(response.requestId, reqId);
  await expect(await api('request', ministry, { data }), 200);
  const record = await expect(await api('request', ministry, { query: { id: reqId } }), 200);
  assert.equal(record.status, 'additional');
  assert.equal(record.questions.length, 3);
  assert.equal(record.files[0].name, 'ministry.pdf');
  await expect(await api('comment', ministry, { data: { id: reqId, message: 'We are meeting in the church hall.' } }), 200);
  await expect(await api('request', outsider, { query: { id: reqId } }), 403);
  const review = { id: reqId, action: 'schedule', proposal: { title: 'Youth gathering', location: 'Church hall',
    description: 'All are welcome.', start: '2090-02-03T00:00:00.000Z', end: '2090-02-03T01:00:00.000Z' } };
  await expect(await api('review', ministry, { data: review }), 403);
  await expect(await api('review', operator, { data: review }), 200);
  assert.equal((await expect(await api('public'), 200)).items.length, 0);
  const sent = [];
  const sender = async (record, id) => { sent.push({ record, id }); return true; };
  await processStudio(sender, async () => false);
  const pending = await expect(await api('request', ministry, { query: { id: reqId } }), 200);
  assert.equal(pending.status, 'verifying');
  assert.ok(!sent.some(mail => mail.record.title === 'Your website update is live'));
  const item = (await expect(await api('public'), 200)).items[0];
  assert.equal(item.title, 'Youth gathering');
  assert.equal(item.page, 'kids');
  assert.equal(item.email, undefined);
  await processStudio(sender);
  const completed = await expect(await api('request', ministry, { query: { id: reqId } }), 200);
  assert.equal(completed.status, 'completed');
  assert.equal(new URL(completed.publishedLink).searchParams.get('page'), 'kids');
  assert.equal(new URL(completed.publishedLink).hash, '#studio-' + reqId);
  assert.equal(sent.filter(mail => mail.record.title === 'Your website update is live').length, 1);
  await processStudio(sender);
  assert.equal(sent.filter(mail => mail.record.title === 'Your website update is live').length, 1);
  await expect(await api('review', operator, { data: { id: reqId, action: 'rollback' } }), 200);
  assert.deepEqual((await expect(await api('public'), 200)).items, []);
});

test('expired content leaves the verification queue without a completion notification', async () => {
  const reqId = randomUUID();
  const proposal = { title: 'Temporary announcement', description: 'A short notice.' };
  await expect(await api('request', ministry, { data: {
    id: reqId, type: 'announcement', details: 'Post a temporary announcement.', location: 'Home', proposal
  } }), 200);
  await expect(await api('review', operator, { data: { id: reqId, action: 'schedule', proposal } }), 200);
  const sent = [];
  const sender = async record => { sent.push(record); return true; };
  await processStudio(sender, async () => false);
  await workspace.collection('published').doc(reqId).update({ expiresAt: '2000-01-01T00:00:00.000Z' });
  const attempted = [];
  await processStudio(sender, async (_origin, _tenant, id) => {
    attempted.push(id);
    return false;
  });
  assert.ok(!attempted.includes(reqId));
  const record = await expect(await api('request', ministry, { query: { id: reqId } }), 200);
  assert.equal(record.status, 'declined');
  assert.ok(record.timeline.some(item => /expired before public availability/.test(item.message)));
  assert.deepEqual((await expect(await api('public'), 200)).items, []);
  assert.ok(!sent.some(mail => mail.title === 'Your website update is live'));
});

test('starting point validation and a rendered sermon share page', async () => {
  const form = await fetch(origin + '/api/forms', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'starting_point', first: 'Example', email: 'example@example.test' })
  });
  assert.equal(form.status, 400);
  const key = 'test-' + randomUUID();
  await app.doc('sermons/' + key).set({ published: true, title: 'A hopeful message', speaker: 'Pastor Dave',
    audioUrl: 'https://example.test/audio.mp3', allowDownload: true });
  const share = await fetch(origin + '/share?message=' + key);
  assert.equal(share.status, 200);
  assert.match(await share.text(), /og:title" content="A hopeful message"/);
  const privateMessage = key + '-private';
  await app.doc('sermons/' + privateMessage).set({ published: false, title: 'Private content', audioUrl: 'https://example.test/audio.mp3' });
  const privateShare = await fetch(origin + '/share?message=' + privateMessage);
  assert.equal(privateShare.status, 404);
});

test('BGM invitation, verified first sign-in welcome, and suspension complete the staff lifecycle', async () => {
  const address = 'invited-' + randomUUID() + '@example.test';
  const invite = { email: address, name: 'Invited Staff', role: 'media' };
  await expect(await api('invite', ministry, { data: invite }), 403);
  await expect(await api('invite', operator, { data: invite }), 200);
  await expect(await api('invite', operator, { data: invite }), 409);
  const account = await getAuth().getUserByEmail(address);
  const delivered = [];
  const deliver = async record => {
    if (record.to === address) delivered.push(record);
    return true;
  };
  await processStudio(deliver);
  assert.deepEqual(delivered.map(record => record.title), ['Your Website Studio invitation']);
  const invitation = new URL(delivered[0].link);
  assert.equal(invitation.searchParams.get('continueUrl'), origin + '/admin');
  const oobCode = invitation.searchParams.get('oobCode');
  const authEndpoint = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:';
  async function post(method, body) {
    return fetch(authEndpoint + method + '?key=fake-api-key', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }
  assert.equal(account.emailVerified, false);
  assert.equal((await post('resetPassword', { oobCode, newPassword: password })).status, 200);
  const token = async () => ({ token: (await (await post('signInWithPassword',
    { email: address, password, returnSecureToken: true })).json()).idToken });
  const recovered = await getAuth().getUserByEmail(address);
  if (!recovered.emailVerified) {
    await expect(await api('profile', await token()), 403);
    const verification = new URL(await getAuth().generateEmailVerificationLink(address)).searchParams.get('oobCode');
    assert.equal((await post('update', { oobCode: verification })).status, 200);
  }
  const signedIn = await token();
  assert.equal((await expect(await api('profile', signedIn), 200)).welcomePending, true);
  await expect(await api('welcome', outsider, { data: {} }), 403);
  const welcomes = await Promise.all([api('welcome', signedIn, { data: {} }), api('welcome', signedIn, { data: {} })]);
  for (const response of welcomes) await expect(response, 200);
  assert.equal((await expect(await api('profile', signedIn), 200)).welcomePending, false);
  await processStudio(deliver);
  assert.deepEqual(delivered.map(record => record.title), ['Your Website Studio invitation', 'Welcome to Website Studio']);
  assert.equal(delivered[1].link, origin + '/admin');
  await expect(await api('member', operator, { data: { id: account.uid, active: false } }), 200);
  await expect(await api('profile', await token()), 403);
});

test('registration is stored privately and sends one staff message and one confirmation', async () => {
  const submissions = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    submissions.push({ messages: JSON.parse(Buffer.concat(chunks)), key: req.headers['idempotency-key'] });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'staff-message' }, { id: 'confirmation' }] }));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(5003, '127.0.0.1', resolve));
  const data = { kind: 'starting_point', first: 'Taylor', last: 'Example', phone: '4155550100',
    email: 'registration@example.test', preference: 'Email', submissionId: randomUUID() };
  const send = () => fetch(origin + '/api/forms', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(data) });
  try {
    await expect(await send(), 200);
    await expect(await send(), 200);
    assert.equal(submissions.length, 1);
    assert.deepEqual(submissions[0].messages.map(message => message.to), [['info@baymarin.org'], [data.email]]);
    assert.match(submissions[0].messages[1].html, /STARTING POINT REGISTRATION/);
    assert.match(submissions[0].key, /^starting-point-/);
    const stored = await app.doc('studio_tenants/baymarin/registrations/' + data.submissionId).get();
    assert.equal(stored.data().delivery, 'accepted');
    await expect(await api('registrations', ministry), 403);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
