'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { analyze, publishedContent, attachment, publicItem } = require('../functions/studio-model');
const { sharePage } = require('../functions/sermon-share');
const { fetchCalendar } = require('../functions/planning-center');

test('ambiguous requests ask for location and named locations are inferred', () => {
  const location = "I'm not sure — help me find the right location.";
  assert.equal(analyze({ details: 'Please change the picture.', location }).status, 'additional');
  assert.equal(analyze({ details: 'Please change the photo on the Sundays page.', location }).location, 'Sundays');
  assert.equal(analyze({ details: 'Please restructure the website.', channel: 'bgm', location }).estimate, '');
});

test('structured drafts ask only for missing fields and reject unsafe links and invalid dates', () => {
  const input = { type: 'event', location: 'Events', details: 'Add a gathering.', proposal: { title: 'Sunday lunch' } };
  const result = analyze(input);
  assert.equal(result.questions.length, 3);
  assert.ok(!result.questions.some(question => question.includes('called')));
  assert.throws(() => analyze({ ...input, supportingUrl: 'javascript:alert(1)' }), /HTTPS/);
  assert.throws(() => analyze({ ...input, requestedAt: '2026-02-30T10:00:00.000Z' }), /valid date/);
  assert.throws(() => publishedContent(result, { proposal: input.proposal }), /complete the proposed/i);
});

test('publishing and expiration keep internal metadata private', () => {
  const now = '2030-01-01T00:00:00.000Z';
  const publishAt = '2030-01-02T00:00:00.000Z';
  const expiresAt = '2030-01-03T00:00:00.000Z';
  const plan = publishedContent({ type: 'announcement' }, { publishAt, expiresAt,
    proposal: { title: 'Service update', description: 'Join us on Sunday.' } }, now);
  assert.equal(publicItem(plan, now), null);
  assert.equal(publicItem(plan, expiresAt), null);
  assert.equal(publicItem({ ...plan, privateEmail: 'private@example.test' }, publishAt).privateEmail, undefined);
  assert.throws(() => publishedContent({ type: 'announcement' }, { ...plan, proposal: plan, expiresAt: publishAt }, now), /expiration/i);
});

test('media uploads reject type spoofing and executables', () => {
  const pdf = Buffer.from('%PDF-1.4');
  assert.deepEqual(attachment('A document.pdf', 'application/pdf', pdf), { name: 'A document.pdf', mime: 'application/pdf', bytes: 8 });
  assert.throws(() => attachment('recording.png', 'image/png', pdf), /supported file/);
  assert.throws(() => attachment('launch.html', 'text/html', Buffer.from('<script>')), /supported file/);
});

test('share links render escaped, sermon-specific metadata and honor download restrictions', () => {
  const result = sharePage({ title: 'Faith & "Grace"', speaker: '<Dave>', audioUrl: 'https://example.test/audio.mp3' }, 'sermon-1', 'https://example.test');
  assert.match(result, /og:title" content="Faith &amp; &quot;Grace&quot;/);
  assert.match(result, /&lt;Dave&gt;/);
  assert.doesNotMatch(result, /id="download"/);
  assert.match(sharePage({ title: 'Faith', allowDownload: true, audioUrl: 'https://example.test/audio.mp3' }, 'sermon-1', 'https://example.test'), /id="download"/);
});

test('Calendar reads only allowlisted public instances and rejects external pagination', async () => {
  const attrs = { starts_at: '2090-01-01T10:00:00-08:00', ends_at: '2090-01-01T11:00:00-08:00' };
  const item = (id, event) => ({ id, type: 'EventInstance', attributes: attrs, relationships: { event: { data: { id: event } } } });
  const included = [{ id: 'a', type: 'Event', attributes: { name: 'Public event', visible_in_church_center: true } },
    { id: 'b', type: 'Event', attributes: { name: 'Private event', visible_in_church_center: false } }];
  const body = { data: [item('1', 'a'), item('2', 'b')], included };
  const fetcher = async (url, options) => {
    assert.equal(url.hostname, 'api.planningcenteronline.com');
    assert.equal(options.redirect, 'error');
    return Response.json(body);
  };
  const result = await fetchCalendar('sample', 'local-test', ['a', 'b'], fetcher);
  assert.deepEqual(result.map(event => event.title), ['Public event']);
  await assert.rejects(fetchCalendar('sample', 'local-test', ['a'], async () =>
    Response.json({ ...body, links: { next: 'https://outside.example.test/' } })), /unexpected pagination/);
});

test('inbox intake extracts plaintext and ignores automated and sensitive messages', () => {
  const { parseGmail } = require('../functions/studio-inbox');
  const message = (subject, body, extra = []) => ({ threadId: 'abc', payload: {
    mimeType: 'text/plain', headers: [{ name: 'From', value: 'Taylor <taylor@example.test>' },
      { name: 'Subject', value: subject }, ...extra],
    body: { data: Buffer.from(body).toString('base64url') }
  } });
  const accepted = parseGmail(message('Website update', 'Please add our event.\nOn Monday you wrote:\nQuoted text'));
  assert.equal(accepted.address, 'taylor@example.test');
  assert.equal(accepted.body, 'Please add our event.');
  assert.equal(parseGmail(message('Payroll', 'Share this file')), null);
  assert.equal(parseGmail(message('Update', 'Confirmed', [{ name: 'Auto-Submitted', value: 'auto-replied' }])), null);
});
