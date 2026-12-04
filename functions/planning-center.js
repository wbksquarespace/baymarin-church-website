'use strict';

const { getFirestore } = require('firebase-admin/firestore');
const { analyze, id } = require('./studio-model');

async function fetchCalendar(appId, key, permittedIds, fetcher = fetch) {
  const credentials = Buffer.from(appId + ':' + key).toString('base64');
  const allow = new Set(permittedIds);
  const initial = new URL('https://api.planningcenteronline.com/calendar/v2/event_instances');
  initial.search = new URLSearchParams({ filter: 'future', include: 'event', per_page: '100' });
  let url = initial;
  const result = [];
  for (let page = 0; url && page < 10; page++) {
    if (url.origin !== initial.origin || url.pathname !== initial.pathname) throw new Error('Calendar response contained an unexpected pagination link.');
    const response = await fetcher(url, { headers: { Authorization: 'Basic ' + credentials, Accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Planning Center Calendar returned ' + response.status);
    const body = await response.json();
    if (!Array.isArray(body.data)) throw new Error('Unexpected Planning Center Calendar response.');
    const events = new Map((body.included || []).filter(item => item.type === 'Event' && allow.has(item.id)).map(item => [item.id, item.attributes]));
    for (const instance of body.data) {
      const relatedId = instance.relationships?.event?.data?.id;
      const event = events.get(relatedId);
      if (!event || instance.type !== 'EventInstance' || event.visible_in_church_center !== true) continue;
      const start = new Date(instance.attributes.starts_at);
      const end = new Date(instance.attributes.ends_at);
      if (!Number.isFinite(+start) || !Number.isFinite(+end) || end <= start || end <= new Date()) continue;
      result.push({ externalId: id(instance.id), title: event.name, start: start.toISOString(), end: end.toISOString() });
    }
    url = body.links?.next ? new URL(body.links.next, initial) : null;
  }
  return result;
}

async function syncChurchCenter(appId, key) {
  if (!appId || !key) throw new Error('Planning Center Calendar credentials are required.');
  const db = getFirestore();
  const config = db.doc('studio_tenants/baymarin');
  const settings = (await config.get()).data();
  if (!settings?.active || !settings.calendarSyncEnabled || !settings.churchCenterCalendarEventIds?.length) return 0;
  const events = await fetchCalendar(appId, key, settings.churchCenterCalendarEventIds);
  for (const event of events) {
    const ref = config.collection('requests').doc('pco-' + event.externalId);
    const at = new Date().toISOString();
    const record = analyze({ type: 'event', details: 'Imported from Planning Center Calendar for BayMarin review.',
      location: 'Events', proposal: { title: event.title, start: event.start, end: event.end } });
    await db.runTransaction(async tx => {
      const doc = await tx.get(ref);
      if (doc.exists) return;
      tx.create(ref, { ...record, id: ref.id, source: 'planning-center-calendar', owner: '', name: 'Planning Center Calendar',
        role: 'integration', ministry: '', email: '', notify: false, files: [], createdAt: at, updatedAt: at });
      tx.create(ref.collection('timeline').doc(), { actor: 'Planning Center Calendar', status: record.status,
        message: record.questions.join('\n'), at });
    });
  }
  return events.length;
}

module.exports = { fetchCalendar, syncChurchCenter };
