'use strict';

const { getFirestore } = require('firebase-admin/firestore');
const { createHash } = require('node:crypto');
const { text, email, fail } = require('./studio-model');

const asset = '/assets/baymarin-share-card.png';
const escape = input => String(input ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const secureUrl = value => typeof value === 'string' && /^https:\/\//.test(value) ? value : '';
let catalogCache = { items: [], until: 0 };
const hostingOrigin = () => process.env.FUNCTIONS_EMULATOR === 'true'
  ? 'http://127.0.0.1:5000'
  : 'https://' + (process.env.GCLOUD_PROJECT || 'bay-marin-church-website') + '.web.app';

async function findMessage(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 1000) return null;
  if (/^[\w-]{1,160}$/.test(raw)) {
    const snap = await getFirestore().collection('sermons').doc(raw).get();
    const record = snap.data();
    return record?.published === true && record.allowShare !== false && secureUrl(record.audioUrl) ? record : null;
  }
  if (catalogCache.until < Date.now()) {
    const result = await fetch(hostingOrigin() + '/assets/baymarin-messages-catalog.json', { signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (!result.ok) return null;
    const body = await result.json();
    catalogCache = { items: Array.isArray(body.messages) ? body.messages : [], until: Date.now() + 300_000 };
  }
  return catalogCache.items.find(message => message.allowShare !== false && secureUrl(message.audioUrl) &&
    [message.id, message.audioUrl, message.legacyAudioUrl, message.audioPath].includes(raw)) || null;
}

function sharePage(message, key, origin) {
  const title = message.title || 'BayMarin message';
  const speaker = message.speaker || 'BayMarin Church';
  const artwork = secureUrl(message.artworkUrl) || secureUrl(message.seriesArtworkUrl) || origin + asset;
  const resource = secureUrl(message.audioUrl);
  const canonical = origin + '/share?message=' + encodeURIComponent(key);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>${escape(title)} | BayMarin Church</title><link rel="canonical" href="${escape(canonical)}">
<meta property="og:type" content="website"><meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(speaker)} · BayMarin Church">
<meta property="og:image" content="${escape(artwork)}"><meta property="og:url" content="${escape(canonical)}">
<link rel="icon" href="/assets/baymarin-tree-green.svg"><link rel="stylesheet" href="/assets/baymarin-share.css">
<script src="/assets/baymarin-share-recipient.js" defer></script></head><body>
<header><a href="/"><img src="/assets/baymarin-tree-white.svg" alt="">BayMarin Church</a></header>
<main><article>
<p>Someone sent you a BayMarin message.</p><p id="from" hidden></p><blockquote id="note" hidden></blockquote>
<img class="artwork" src="${escape(artwork)}" alt=""><h1>${escape(title)}</h1>
<p>${escape([speaker, message.series, message.date].filter(Boolean).join(' · '))}</p>
<audio controls preload="none" src="${escape(resource)}" aria-label="Listen to ${escape(title)}"></audio>
<p id="download-status" role="status"></p><div class="actions">
<button id="listen" type="button">Listen Now</button>
${message.allowDownload === true ? '<a id="download" href="' + escape(resource) + '">Download Message</a>' : ''}
<a href="/?page=messages">Explore More Messages</a><a href="/?page=expect">Visit BayMarin</a>
</div></article></main></body></html>`;
}

async function serveShare(req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) return res.sendStatus(405);
  try {
    const message = await findMessage(req.query.message);
    if (!message) return res.status(404).type('html').send('<h1>Message unavailable</h1><p><a href="/?page=messages">Explore BayMarin messages</a></p>');
    res.set('Cache-Control', 'public, max-age=60, s-maxage=120').type('html')
      .send(sharePage(message, req.query.message, hostingOrigin()));
  } catch (error) {
    console.error('Sermon link unavailable', error.code || error.name);
    res.status(503).type('html').send('<h1>Message temporarily unavailable</h1><p><a href="/?page=messages">Explore BayMarin messages</a></p>');
  }
}
const digest = value => createHash('sha256').update(value).digest('hex');
async function shareByEmail(req, send, challengeSecret) {
  if (req.method !== 'POST' || !req.is('application/json') || req.rawBody?.length > 5000) fail(400, 'Send a valid share request.');
  const data = req.body || {};
  const name = text(data.sender, 80, true);
  const recipient = email(data.recipient);
  const note = text(data.note, 500);
  const token = text(data.token, 2048, true);
  if (data.website || !challengeSecret) fail(400, 'Email sharing is currently unavailable.');
  const origin = new URL(req.get('origin') || hostingOrigin());
  if (![new URL(hostingOrigin()).hostname, 'baymarin.org', 'www.baymarin.org'].includes(origin.hostname)) fail(403, 'Open BayMarin to share this message.');
  const challenge = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST', body: new URLSearchParams({ secret: challengeSecret, response: token }),
    signal: AbortSignal.timeout(5000)
  });
  const verification = await challenge.json();
  if (!verification.success || verification.hostname !== origin.hostname || verification.action !== 'sermon_share') fail(403, 'Complete the verification and try again.');
  const message = await findMessage(data.key);
  if (!message) fail(404, 'This message is not available to share.');
  const day = new Date().toISOString().slice(0, 10);
  const limits = getFirestore().collection('sermon_share_limits');
  const checks = [[limits.doc(digest(day + 'ip' + (req.ip || 'unknown'))), 10], [limits.doc(digest(day + 'recipient' + recipient)), 2]];
  await getFirestore().runTransaction(async tx => {
    const snapshots = await Promise.all(checks.map(([ref]) => tx.get(ref)));
    snapshots.forEach((snapshot, index) => {
      if ((snapshot.data()?.count || 0) >= checks[index][1]) fail(429, 'Please try again tomorrow or use your email app.');
    });
    snapshots.forEach((snapshot, index) => tx.set(checks[index][0], {
      count: (snapshot.data()?.count || 0) + 1, expiresAt: new Date(Date.now() + 2 * 86400000)
    }));
  });
  const link = origin.origin + '/share?message=' + encodeURIComponent(data.key) + '#' + new URLSearchParams({ from: name, note });
  const artwork = secureUrl(message.artworkUrl) || secureUrl(message.seriesArtworkUrl) || origin.origin + asset;
  await send({ recipient, name, note, message, link, artwork });
}
module.exports = { serveShare, sharePage, shareByEmail };
