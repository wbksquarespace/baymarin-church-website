'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');

const origin = 'http://127.0.0.1:5000';
const nativeChromium = process.env.BAYMARIN_CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const routes = ['home', 'new', 'starting-point', 'membership', 'about', 'expect', 'story', 'team', 'grow',
  'groups', 'kids', 'baptisms', 'messages', 'serve', 'join', 'partners', 'resources', 'prayer', 'contact', 'directions', 'events', 'give'];
const sizes = [[360, 800], [390, 844], [768, 1024], [820, 1180], [1024, 768], [1180, 820], [1440, 900]];

async function browserTest(fn) {
  const browser = await chromium.launch({ executablePath: nativeChromium, args: ['--no-sandbox'] });
  try { await fn(browser); }
  finally { await browser.close(); }
}

test('public routes remain usable across phone, tablet and desktop layouts', { timeout: 90000 }, () => browserTest(async browser => {
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  const errors = [];
  const layout = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.baymarinNavigate('home'));
    const wordmark = await page.locator('#nav .wordmark').evaluate(el => {
      const name = el.querySelector('.bm-wordmark-name').getBoundingClientRect();
      const church = el.querySelector('.bm-wordmark-church').getBoundingClientRect();
      return { offset: Math.abs((name.left + name.right - church.left - church.right) / 2), gap: church.top - name.bottom };
    });
    assert.ok(wordmark.offset <= 1 && wordmark.gap >= 0 && wordmark.gap <= 5);
    for (const route of routes) {
      const result = await page.evaluate(route => {
        window.baymarinNavigate(route);
        const internal = document.getElementById('internalPage').classList.contains('active');
        return {
          width: document.documentElement.scrollWidth,
          internal,
          heading: [...document.querySelectorAll('main h1, [role="main"] h1')]
            .find(heading => heading.getClientRects().length)?.textContent
        };
      }, route);
      if (result.width > width + 2 || result.internal !== (route !== 'home') || !result.heading) layout.push({ route, width, ...result, viewport: width });
    }
  }
  assert.deepEqual(layout, []);
  assert.deepEqual(errors, []);
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.evaluate(() => window.baymarinNavigate('home'));
  assert.deepEqual(await page.locator('#homepage > :is(#mission, #video, #leadership)').evaluateAll(
    sections => sections.map(section => section.id)
  ), ['mission', 'video', 'leadership']);
  const centered = await page.locator('#bmStoryHeadline').evaluate(el => getComputedStyle(el).textAlign);
  assert.equal(centered, 'center');
  assert.ok((await page.locator('#nav .bm-tree').boundingBox()).width >= 31);
  await page.locator('#menuBtn').click();
  assert.equal(await page.locator('#menuBtn').getAttribute('aria-expanded'), 'true');
  await page.locator('#menu').getByRole('button', { name: "I'm New Here" }).click();
  await page.locator('#menu').getByText('Starting Point', { exact: true }).click();
  assert.equal(await page.locator('#pageTitle').textContent(), 'Starting Point');
  await page.locator('#menuBtn').click();
  await page.locator('#menu').getByRole('button', { name: 'Grow' }).click();
  await page.locator('#menu').getByRole('link', { name: 'Events', exact: true }).click();
  assert.equal(await page.locator('#pageTitle').textContent(), 'Events & Calendar');
  assert.match(await page.getByRole('link', { name: 'View Church Center Events' }).getAttribute('href'), /churchcenter\.com/);
  await page.goto(origin + '/#leadership', { waitUntil: 'domcontentloaded' });
  const team = page.locator('#leadership');
  await team.getByRole('heading', { name: 'Meet our team.' }).waitFor();
  assert.equal(await team.locator('img').count(), 0);
  await team.getByRole('link', { name: 'Get to know the team' }).click();
  await page.locator('#team-directory').getByRole('heading', { name: 'Meet our team.' }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('page'), 'about');
  assert.equal(new URL(page.url()).hash, '#team-directory');
  await page.getByRole('button', { name: 'Meet Jonathan' }).click();
  await page.getByRole('dialog', { name: 'Jonathan Moe' }).waitFor();
}));

test('Sunday visitors can open Directions, choose a map app, and find arrival details', { timeout: 30000 }, () => browserTest(async browser => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  await page.goto(origin + '/?page=new', { waitUntil: 'domcontentloaded' });
  await page.getByRole('link', { name: 'Directions & parking' }).first().click();
  assert.equal(new URL(page.url()).pathname, '/directions');
  await page.getByRole('heading', { name: 'Find your way to BayMarin.' }).waitFor();
  const apps = page.getByRole('navigation', { name: 'Navigation apps' });
  for (const [label, host, parameter] of [
    ['Apple Maps', 'maps.apple.com', 'daddr'],
    ['Google Maps', 'www.google.com', 'destination'],
    ['Waze', 'www.waze.com', 'q']
  ]) {
    const app = apps.getByRole('link', { name: label, exact: true });
    const link = new URL(await app.getAttribute('href'));
    assert.equal(link.hostname, host);
    assert.match(link.searchParams.get(parameter), /50 Acacia Avenue, San Rafael/);
    const arrow = app.locator('.bm-arrow-external[aria-hidden="true"]');
    assert.ok(await arrow.isVisible());
    assert.equal(await arrow.evaluate(el => getComputedStyle(el, '::after').borderTopColor), 'rgb(23, 79, 57)');
  }
  await page.getByRole('link', { name: 'See the campus map' }).click();
  assert.equal(new URL(page.url()).hash, '#campus-map');
  const map = page.getByRole('group', { name: 'Campus map markers' });
  const places = page.getByRole('group', { name: 'Choose a campus location' });
  await map.getByRole('button', { name: 'Conlan Center' }).click();
  assert.equal(await places.getByRole('button', { name: 'Conlan Center' }).getAttribute('aria-pressed'), 'true');
  await page.locator('.bm-campus-instructions').getByText('1475 Grand Avenue', { exact: false }).waitFor();
  await places.getByRole('button', { name: 'Guzman Hall' }).focus();
  await page.keyboard.press('Enter');
  assert.equal(await map.getByRole('button', { name: 'Guzman Hall' }).getAttribute('aria-pressed'), 'true');
  await page.locator('.bm-campus-instructions').getByText('Welcome Team volunteer', { exact: false }).waitFor();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await page.getByRole('button', { name: 'Copy address' }).click();
  await page.getByRole('status').getByText('Address copied.').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '50 Acacia Avenue, San Rafael, CA 94901');
  const northbound = page.getByText('Coming northbound', { exact: true });
  await northbound.click();
  assert.equal(await northbound.locator('.bm-arrow-chevron').evaluate(el => getComputedStyle(el).rotate), '180deg');
  await page.getByText('turn right onto Belle Avenue', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Plan your visit' }).click();
  await page.getByRole('dialog', { name: 'Plan your first visit.' }).waitFor();
}));

test('first-time and returning visitors can find Sunday logistics and member resources', { timeout: 30000 }, () => browserTest(async browser => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const hero = page.locator('.hero');
  const banner = page.locator('.topline');
  await banner.getByText('Sundays at 10:00 AM', { exact: true }).waitFor();
  await banner.getByText('Guzman Hall · San Rafael', { exact: true }).waitFor();
  assert.equal(await hero.getByText(/Sundays at 10/).count(), 0);
  await hero.getByText(/coming back after a while.*No RSVP needed/).waitFor();
  assert.equal(await hero.getByRole('link', { name: 'Directions & parking' }).getAttribute('href'), '/directions');
  await hero.getByRole('link', { name: 'What to Expect on Sunday' }).click();
  await page.locator('.bm34-intro').getByText(/No RSVP needed/).waitFor();
  await page.goBack({ waitUntil: 'domcontentloaded' });
  const resources = page.getByRole('navigation', { name: 'Community links' });
  for (const [name, route] of [['Events', 'events'], ['Community groups', 'groups'], ['Prayer & care', 'prayer']]) {
    await resources.getByRole('link', { name }).click();
    assert.equal(new URL(page.url()).searchParams.get('page'), route);
    await page.locator('#internalPage').getByRole('heading', { level: 1 }).waitFor();
    await page.goBack({ waitUntil: 'domcontentloaded' });
  }
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.locator('#menu').getByRole('link', { name: 'Messages', exact: true }).click();
  await page.getByRole('heading', { name: 'Messages', exact: true, level: 1 }).waitFor();
}));

test('bookmarked Squarespace URLs reach the corresponding Firebase page or preserved resource', { timeout: 30000 }, () => browserTest(async browser => {
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  for (const [path, route] of [
    ['/new-here', 'new'], ['/familycircles', 'groups'], ['/youthkids', 'kids'],
    ['/ministrypartners', 'partners'], ['/prayerrequest', 'prayer'],
    ['/about', 'about'], ['/events', 'events'], ['/give', 'give']
  ]) {
    await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.locator('#pagePanel').getAttribute('data-page'), route, path);
  }
  for (const path of [
    '/calendar', '/links', '/prayer-team-covenant', '/survey', '/events/tekzh47pp7wyabg',
    '/events/https/baymarinchurchcentercom/registrations/events/1324985'
  ]) {
    const response = await page.request.get(origin + path, { maxRedirects: 0 });
    assert.equal(response.status(), 302, path);
    assert.equal(response.headers().location, 'https://baymarin.squarespace.com' + path);
  }
}));

test('homepage shows the new sermon and a working Advent series link', { timeout: 30000 }, () => browserTest(async browser => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.locator('#latest-message').getByRole('heading', { name: 'Advent, Week 1' }).waitFor();
  assert.equal(await page.locator('#bmLatestSpeaker').textContent(), 'DAVE ROBINSON');
  const source = page.locator('#bmLatestAudio source');
  assert.match(await source.getAttribute('src'), /11\.29\.26.*Advent/);
  await page.getByRole('link', { name: /Explore the Advent series/i }).click();
  assert.equal(new URL(page.url()).pathname, '/messages');
  assert.equal(await page.locator('#bmSeriesFilter').inputValue(), 'Advent');
  await page.locator('#bmMessageArchive').getByText('Advent, Week 1', { exact: true }).first().waitFor();
  assert.equal(await page.locator('#bmMessageArchive').getByText("Jacob's Wrestling Match", { exact: true }).count(), 0);
  await page.locator('#bmSeriesFilter').selectOption('all');
  await page.locator('#bmMessageArchive').getByText("Jacob's Wrestling Match", { exact: true }).first().waitFor();
}));

test('homepage connect form submits with the keyboard and shows confirmation', { timeout: 30000 }, () => browserTest(async browser => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  let submission;
  await page.route('**/api/forms', route => {
    submission = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const connect = page.locator('#bmConnectForm');
  await connect.getByLabel('Your name').fill('Taylor Example');
  await connect.getByLabel('Email address').fill('taylor@example.test');
  await connect.getByLabel('Email address').press('Enter');
  await connect.getByRole('status').getByText(/Thanks for connecting/).waitFor();
  assert.deepEqual(submission, { kind: 'connect', name: 'Taylor Example', email: 'taylor@example.test' });
}));

test('approved updates appear on their selected page and legacy updates stay discoverable', { timeout: 30000 }, () => browserTest(async browser => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  await page.route('**/api/studio/public', route => route.fulfill({ json: { items: [
    { id: 'family-night', type: 'event', page: 'kids', title: 'Family Night', description: 'Games and dinner.' },
    { id: 'family-news', type: 'announcement', page: 'kids', title: 'Family News', description: 'This week in family ministry.' },
    { id: 'community-night', type: 'event', title: 'Community Night', description: 'An existing public event.' },
    { id: 'welcome', type: 'announcement', title: 'Welcome', description: 'An existing home announcement.' }
  ] } }));
  await page.goto(origin + '/?page=kids#studio-family-night', { waitUntil: 'domcontentloaded' });
  await page.locator('#studio-family-night').waitFor();
  await page.locator('#studio-family-news').waitFor();
  assert.equal(await page.locator('#studio-community-night').count(), 0);
  await page.evaluate(() => window.baymarinNavigate('groups'));
  await page.locator('#studio-community-night').waitFor();
  assert.equal(await page.locator('#studio-family-night').count(), 0);
  await page.evaluate(() => window.baymarinNavigate('home'));
  await page.locator('#studio-welcome').waitFor();
}));

test('native registration submits its fields without leaving BayMarin', { timeout: 30000 }, () => browserTest(async browser => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  let sent;
  await page.route('**/api/forms', async route => {
    sent = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto(origin + '/?page=starting-point', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-bm-starting-point]').first().click();
  const dialog = page.getByRole('dialog', { name: 'Sign up for Starting Point' });
  await dialog.getByLabel('First name').fill('Taylor');
  await dialog.getByLabel('Last name').fill('Example');
  await dialog.getByLabel('Email address').fill('taylor@example.test');
  await dialog.getByLabel('Phone', { exact: true }).fill('4155550100');
  await dialog.getByLabel('Preferred contact method').selectOption('Phone');
  await dialog.getByRole('button', { name: 'Sign Up for Starting Point' }).click();
  await dialog.getByText('Your Starting Point registration was received.', { exact: false }).waitFor();
  assert.deepEqual([sent.kind, sent.first, sent.last, sent.preference], ['starting_point', 'Taylor', 'Example', 'Phone']);
  assert.ok(page.url().startsWith(origin));
  await page.keyboard.press('Escape');
  assert.equal(await dialog.isVisible(), false);
}));

test('homepage share dialog and recipient show the selected message, email and SMS links', { timeout: 45000 }, () => browserTest(async browser => {
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.locator('#bmLatestShare').getByRole('button', { name: 'Share with a Friend' }).click();
  const dialog = page.getByRole('dialog', { name: 'Share with a Friend' });
  await dialog.getByLabel('Your name (optional)').fill('Taylor');
  await dialog.getByLabel('Personal message (optional)').fill('I thought you would like this.');
  const email = await dialog.getByRole('link', { name: 'Email', exact: true }).getAttribute('href');
  assert.match(decodeURIComponent(email), /I thought you would like this/);
  assert.match(await dialog.getByRole('link', { name: 'Text Message' }).getAttribute('href'), /^sms:/);
  const shared = new URLSearchParams(email.slice(email.indexOf('?') + 1)).get('body').split('\n\n').at(-1);
  await page.goto(shared, { waitUntil: 'domcontentloaded' });
  await page.getByText('Taylor thought this message might encourage you today.').waitFor();
  assert.equal(await page.locator('blockquote').textContent(), 'I thought you would like this.');
  assert.ok(await page.getByRole('button', { name: 'Listen Now' }).isVisible());
  assert.ok(await page.getByRole('link', { name: 'Explore More Messages' }).isVisible());
  const metadata = await page.locator('meta[property="og:image"]').getAttribute('content');
  assert.match(metadata, /baymarin-share-card.png|https:\/\//);
}));

test('the welcome video loads actual media metadata', { timeout: 30000 }, () => browserTest(async browser => {
  const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const mediaRequests = [];
  page.on('request', request => {
    if (request.resourceType() === 'media') mediaRequests.push(request.url());
  });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.locator('#bmLatestTitle').waitFor();
  assert.equal(mediaRequests.length, 0, 'The homepage should defer audio and video until they are needed.');
  await page.locator('#bmWelcomeVideo').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => {
    const video = document.querySelector('#bmWelcomeVideo');
    return video.videoWidth > 0 || video.error;
  }, {}, { timeout: 12000 });
  const code = await page.locator('#bmWelcomeVideo').evaluate(video => video.error?.code);
  assert.equal(code, undefined, 'The browser should decode a supported welcome video source.');
  assert.ok(await page.locator('#bmWelcomeVideo').evaluate(video => video.duration > 0));
}));

test('a newly invited pastor sets up and verifies their account, submits a change, and can sign in again', { timeout: 75000 }, () => browserTest(async browser => {
  process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8180';
  const firebase = require('node:module').createRequire(require.resolve('../functions/package.json'));
  const { initializeApp } = firebase('firebase-admin/app');
  const { getAuth } = firebase('firebase-admin/auth');
  const { getFirestore } = firebase('firebase-admin/firestore');
  initializeApp({ projectId: 'demo-baymarin' });
  const email = 'browser-' + randomUUID() + '@example.test';
  const password = 'test-emulator-only-9!';
  const database = getFirestore();
  const tenant = database.doc('studio_tenants/baymarin');
  await tenant.set({ active: true, name: 'BayMarin', publicUrl: origin });
  const authOrigin = 'http://127.0.0.1:9099';
  async function authAction(action, body) {
    const response = await fetch(authOrigin + '/identitytoolkit.googleapis.com/v1/accounts:' + action + '?key=fake-api-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  async function emailCode(requestType) {
    const response = await fetch(authOrigin + '/emulator/v1/projects/demo-baymarin/oobCodes');
    assert.equal(response.status, 200);
    const { oobCodes } = await response.json();
    const code = oobCodes.findLast(code => code.email === email && code.requestType === requestType);
    assert.ok(code, 'The Firebase emulator queued the ' + requestType + ' action.');
    return code.oobCode;
  }
  const operator = await getAuth().createUser({ email: 'operator-' + randomUUID() + '@example.test', password, emailVerified: true });
  await database.doc('studio_bgm/' + operator.uid).set({ active: true });
  const { idToken } = await authAction('signInWithPassword', { email: operator.email, password, returnSecureToken: true });
  const invite = await fetch(origin + '/api/studio/invite?tenant=baymarin', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + idToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, name: 'Pastor Test', role: 'pastor' })
  });
  assert.equal(invite.status, 200, await invite.text());
  const user = await getAuth().getUserByEmail(email);
  assert.equal(user.emailVerified, false);

  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  await page.goto(origin + '/admin', { waitUntil: 'domcontentloaded' });
  assert.ok(await page.getByRole('button', { name: 'Sign in with Google' }).isVisible());
  await page.getByRole('button', { name: 'Set up an account' }).click();
  await page.getByRole('heading', { name: 'Set up your account' }).waitFor();
  await page.getByRole('textbox', { name: 'Email address', exact: true }).fill(email);
  await page.getByRole('button', { name: 'Send setup link' }).click();
  await page.getByText('If your account is ready to set up', { exact: false }).waitFor();
  await authAction('resetPassword', { oobCode: await emailCode('PASSWORD_RESET'), newPassword: 'test-emulator-initial-3!' });
  await page.getByRole('button', { name: 'Back to sign in' }).click();
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  await page.getByRole('heading', { name: 'Reset your password' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Email address', exact: true }).inputValue(), email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await page.getByText('If an account uses this email address', { exact: false }).waitFor();
  await authAction('resetPassword', { oobCode: await emailCode('PASSWORD_RESET'), newPassword: password });
  await page.getByRole('button', { name: 'Back to sign in' }).click();
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const verify = page.getByRole('heading', { name: 'Verify your email' });
  const update = page.getByRole('heading', { name: 'Tell us what you need' });
  await verify.or(update).waitFor({ timeout: 20000 });
  if (await verify.isVisible()) {
    await page.getByRole('button', { name: 'Send verification email' }).click();
    await page.getByText('Check your inbox for a verification link.').waitFor();
    await authAction('update', { oobCode: await emailCode('VERIFY_EMAIL') });
    await page.getByRole('button', { name: 'I verified my email' }).click();
  }
  await update.waitFor({ timeout: 20000 });
  assert.equal((await getAuth().getUser(user.uid)).emailVerified, true);
  assert.ok(await page.locator('#update-options').evaluate(details => !details.open));
  await page.getByLabel('Describe your update').fill('Please change the photograph on the Sundays page.');
  await page.getByRole('button', { name: 'Submit My Update' }).click();
  await page.getByText('Your request was received.', { exact: false }).waitFor();
  await page.getByText('Awaiting BGM Approval', { exact: false }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  const receipt = await tenant.collection('requests').where('owner', '==', user.uid).get();
  assert.equal(receipt.size, 1);
  assert.equal(receipt.docs[0].get('location'), 'Sundays');
  const emails = await tenant.collection('outbox').where('to', '==', email).get();
  assert.deepEqual(emails.docs.map(doc => doc.get('title')).sort(), [
    'We received your website update', 'Welcome to Website Studio', 'Your Website Studio invitation'
  ]);

  await page.getByRole('button', { name: 'Sign out' }).click();
  // The emulator widget works without its decorative CDN scripts and styles.
  await page.context().route('https://unpkg.com/material-components-web@10/dist/**', route => route.abort());
  const [google] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'Sign in with Google' }).click()
  ]);
  await google.waitForLoadState('domcontentloaded');
  await google.getByRole('button', { name: /add new account/i }).click();
  await google.getByLabel('Email', { exact: true }).fill(email);
  await google.getByRole('button', { name: 'Sign in with Google.com' }).click();
  await page.getByRole('heading', { name: 'Tell us what you need' }).waitFor({ timeout: 20000 });
}));
