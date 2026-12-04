'use strict';

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const STATUS = Object.freeze({
  received: 'Received', reviewing: 'Reviewing Request', additional: 'Additional Information Needed',
  preparing: 'Preparing Proposed Update', approval: 'Awaiting BGM Approval', approved: 'Approved',
  scheduled: 'Scheduled', development: 'In Development', publishing: 'Publishing',
  verifying: 'Verifying', completed: 'Completed', declined: 'Unable to Complete'
});
const PUBLIC_PAGES = new Map([
  ['Home', 'home'], ['Sundays', 'new'], ['Starting Point', 'starting-point'], ['Membership', 'membership'],
  ['About Us', 'about'], ['Children and Youth', 'kids'], ['Community Groups', 'groups'], ['Messages', 'messages'],
  ['Events', 'events'], ['Care and Prayer', 'prayer'], ['Serving', 'serve'], ['Contact', 'contact'], ['Giving', 'give']
]);
const LOCATIONS = [...PUBLIC_PAGES.keys(), "I'm not sure — help me find the right location."];

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function text(value, max = 300, required = false) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) fail(400, 'Check the required fields and their lengths.');
  return value.trim();
}
function email(value) {
  const result = text(value, 200, true).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) fail(400, 'Enter a valid email address.');
  return result;
}
function id(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) fail(400, 'Invalid record ID.');
  return value;
}
function date(value, required = false) {
  if (!value && !required) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail(400, 'Enter a valid date and time.');
  return value;
}
function httpsUrl(value) {
  const input = text(value, 1200);
  if (!input) return '';
  let url;
  try { url = new URL(input); } catch { fail(400, 'Enter an HTTPS link.'); }
  if (url.protocol !== 'https:' || url.username || url.password) fail(400, 'Enter an HTTPS link.');
  return url.href;
}
function proposal(type, data = {}) {
  if (type !== 'event' && type !== 'announcement') return null;
  const result = {
    title: text(data.title, 160), description: text(data.description, 2500),
    ministry: text(data.ministry, 100), registrationUrl: httpsUrl(data.registrationUrl)
  };
  if (type === 'event') {
    result.start = date(data.start);
    result.end = date(data.end);
    result.location = text(data.location, 250);
    if (result.start && result.end && result.end <= result.start) fail(400, 'The event must end after it starts.');
  }
  return result;
}
function missing(type, draft) {
  if (!draft) return [];
  const questions = [];
  if (!draft.title) questions.push(type === 'event' ? 'What is the event called?' : 'What headline should the announcement use?');
  if (!draft.description) questions.push('What information should visitors see?');
  if (type === 'event') {
    if (!draft.start || !draft.end) questions.push('When does the event start and end?');
    if (!draft.location) questions.push('Where is the event taking place?');
  }
  return questions;
}
function analyze(input, locations = LOCATIONS) {
  const type = ['event', 'announcement', 'website'].includes(input.type) ? input.type : 'website';
  const channel = input.channel === 'bgm' ? 'bgm' : 'studio';
  const details = text(input.details, 6000, true);
  let location = text(input.location, 100, true);
  if (!locations.includes(location)) fail(400, 'Choose a website location.');
  const intent = details.toLowerCase();
  if (location === locations.at(-1)) {
    if (type === 'event' && locations.includes('Events')) location = 'Events';
    if (type === 'announcement' && locations.includes('Home')) location = 'Home';
    if (type === 'website') {
      const guesses = locations.slice(0, -1).filter(name => intent.includes(name.toLowerCase()));
      if (guesses.length === 1) location = guesses[0];
    }
  }
  const draft = proposal(type, input.proposal);
  const questions = channel === 'bgm' ? [] : missing(type, draft);
  if (type === 'website' && channel === 'studio' && location === locations.at(-1)) questions.push('Where on the website should this change appear? A link or section name will help.');
  const requestedAt = date(input.requestedAt);
  const expiresAt = date(input.expiresAt);
  if (requestedAt && expiresAt && expiresAt <= requestedAt) fail(400, 'Expiration must follow publication.');
  return {
    type, channel, details, location, draft, questions, requestedAt, expiresAt,
    summary: details.split(/\n|(?<=[.!?])\s/)[0].slice(0, 180),
    supportingUrl: httpsUrl(input.supportingUrl),
    estimate: channel === 'bgm' ? '' : type === 'website' ? 'BGM will estimate this after review.' : 'Estimated review in 1–2 business days.',
    status: questions.length ? 'additional' : channel === 'bgm' ? 'received' : 'approval'
  };
}
function publishedContent(record, input, now = new Date().toISOString()) {
  const data = proposal(record.type, input.proposal);
  if (!data || missing(record.type, data).length) fail(400, 'Complete the proposed content before approval.');
  const publishAt = date(input.publishAt) ?? now;
  const expiresAt = date(input.expiresAt) ?? (record.type === 'event' ? data.end : null);
  if (expiresAt && (expiresAt <= publishAt || expiresAt <= now)) fail(400, 'Expiration must follow publication and be in the future.');
  if (record.type === 'event' && data.end <= now) fail(400, 'This event has already ended.');
  const page = PUBLIC_PAGES.get(record.location) || (record.type === 'event' ? 'events' : 'home');
  return { ...data, type: record.type, page, publishAt, expiresAt };
}
const fileFormats = {
  'image/jpeg': { extensions: ['jpg', 'jpeg'], check: b => b.subarray(0, 3).equals(Buffer.from([255, 216, 255])) },
  'image/png': { extensions: ['png'], check: b => b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
  'image/webp': { extensions: ['webp'], check: b => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
  'application/pdf': { extensions: ['pdf'], check: b => b.toString('ascii', 0, 5) === '%PDF-' },
  'audio/mpeg': { extensions: ['mp3'], check: b => b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 255 && (b[1] & 224) === 224) },
  'audio/mp4': { extensions: ['m4a'], check: b => b.toString('ascii', 4, 8) === 'ftyp' },
  'video/mp4': { extensions: ['mp4'], check: b => b.toString('ascii', 4, 8) === 'ftyp' },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { extensions: ['docx'], check: b => b.readUInt32BE() === 0x504b0304 },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': { extensions: ['pptx'], check: b => b.readUInt32BE() === 0x504b0304 }
};
function attachment(name, mime, data) {
  const cleanName = text(name, 120, true).replace(/[^\p{L}\p{N} ._()-]/gu, '_');
  const format = fileFormats[mime];
  if (!Buffer.isBuffer(data) || data.length < 8 || data.length > MAX_FILE_BYTES ||
      !format?.extensions.includes(cleanName.split('.').at(-1).toLowerCase()) || !format.check(data)) {
    fail(400, 'Upload a supported file of 8 MB or less.');
  }
  return { name: cleanName, mime, bytes: data.length };
}
function publicItem(record, now) {
  if (!record?.publishAt || record.publishAt > now || (record.expiresAt && record.expiresAt <= now)) return null;
  const { id, type, title, description, ministry, start, end, location, registrationUrl, page } = record;
  return { id, type, title, description, ministry, start, end, location, registrationUrl, page };
}

module.exports = { STATUS, LOCATIONS, fail, text, email, id, date, httpsUrl, analyze, missing, proposal, publishedContent, attachment, publicItem };
