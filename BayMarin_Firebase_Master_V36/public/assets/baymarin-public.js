'use strict';

for (const dialog of document.querySelectorAll('.bm-public-dialog')) {
  dialog.querySelector('[data-dialog-close]').addEventListener('click', () => dialog.close());
}

const registration = document.getElementById('starting-point-registration');
document.addEventListener('click', event => {
  if (!event.target.closest('[data-bm-starting-point]')) return;
  event.preventDefault();
  registrationId = undefined;
  registration.showModal();
});

let registrationId;
const publicForms = {
  bmStartingRegistration: data => ({ ...data, kind: 'starting_point', submissionId: registrationId ||= crypto.randomUUID() }),
  'bm-contact-v3-form': data => ({ ...data, kind: 'question', topic: data.reason }),
  'bm-care-prayer-form': data => ({
    ...data, kind: 'question', topic: 'Prayer request',
    message: [data.topic, data.support, data.details].filter(Boolean).join('\n')
  })
};
document.addEventListener('submit', async event => {
  const form = event.target;
  const format = publicForms[form.id];
  if (!format) return;
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  let status = form.querySelector('[role="status"]');
  if (!status) {
    status = document.createElement('p');
    status.setAttribute('role', 'status');
    form.append(status);
  }
  button.disabled = true;
  status.textContent = 'Sending…';
  try {
    const response = await fetch('/api/forms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(format(Object.fromEntries(new FormData(form))))
    });
    if (!response.ok || !(await response.json()).ok) throw new Error('Delivery unavailable');
    status.textContent = form.id === 'bmStartingRegistration'
      ? 'Your Starting Point registration was received. Check your inbox for confirmation.'
      : 'Your message was received. Check your inbox for confirmation.';
    form.reset();
    if (form === document.getElementById('bmStartingRegistration')) registrationId = undefined;
  } catch {
    status.textContent = 'We could not confirm your submission. Please try again or email info@baymarin.org.';
  } finally {
    button.disabled = false;
  }
});

if (document.getElementById('bmSermonShare')) {
  const shareDialog = document.getElementById('bmSermonShare');
  const shareAudio = shareDialog.querySelector('audio');
  const note = shareDialog.querySelector('textarea');
  const sender = document.getElementById('bm-share-from');
  const branded = document.getElementById('bm-share-branded');
  let shareKey;
  let challenge;
  let challengeToken;
  const email = shareDialog.querySelector('[data-share-email]');
  const sms = shareDialog.querySelector('[data-share-sms]');
  const copy = shareDialog.querySelector('[data-share-copy]');
  const download = shareDialog.querySelector('[data-share-download]');
  const shareStatus = shareDialog.querySelector('[role="status"]');
  let shareLink;
  let shareMessage;
  let didOpenShared = false;

  function recipientLink() {
    const link = new URL(shareLink);
    if (sender.value.trim() || note.value.trim()) link.hash = new URLSearchParams({ from: sender.value.trim(), note: note.value.trim() });
    return link.href;
  }
  function shareText() {
    return [note.value.trim(), 'Listen to ' + shareMessage.title + ' by ' + (shareMessage.speaker || 'BayMarin Church') + '.', recipientLink()].filter(Boolean).join('\n\n');
  }
  function setShareLinks() {
    email.href = 'mailto:?subject=' + encodeURIComponent(shareMessage.title + ' | BayMarin Church') + '&body=' + encodeURIComponent(shareText());
    const separator = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? '&' : '?';
    sms.href = 'sms:' + separator + 'body=' + encodeURIComponent(shareText());
  }
  function openShare(message, key, recipient = false) {
    shareMessage = message;
    shareKey = key;
    shareLink = new URL('/share?message=' + encodeURIComponent(key), location.origin).href;
    sender.value = '';
    branded.reset();
    if (challenge != null) window.turnstile?.reset(challenge);
    note.value = '';
    shareStatus.textContent = '';
    shareDialog.querySelector('h2').textContent = recipient ? 'Listen to this message' : 'Share with a Friend';
    const art = shareDialog.querySelector('[data-share-art]');
    art.src = /^https:\/\//.test(message.artworkUrl || '') ? message.artworkUrl : '/assets/baymarin-tree-white.svg';
    art.onerror = () => { art.onerror = null; art.src = '/assets/baymarin-tree-white.svg'; };
    shareDialog.querySelector('[data-share-heading]').textContent = message.title;
    shareDialog.querySelector('[data-share-speaker]').textContent = message.speaker || 'BayMarin Church';
    shareAudio.src = message.audioUrl;
    download.hidden = message.allowDownload !== true;
    download.href = message.audioUrl;
    if (!shareDialog.open) shareDialog.showModal();
    setShareLinks();
  }
  window.baymarinShare = {
    open: openShare,
    receive() {
      const shared = window.baymarinSharedMessage;
      if (!shared || didOpenShared) return;
      didOpenShared = true;
      openShare(shared.message, shared.key, true);
    }
  };
  window.baymarinShare.receive();
  note.addEventListener('input', setShareLinks);
  sender.addEventListener('input', setShareLinks);
  const shareSiteKey = document.querySelector('meta[name=baymarin-share-site-key]')?.content;
  if (shareSiteKey) {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onload = () => {
      challenge = window.turnstile.render(branded.querySelector('[data-share-challenge]'), {
        sitekey: shareSiteKey, action: 'sermon_share', callback: token => { challengeToken = token; },
        'expired-callback': () => { challengeToken = null; }
      });
      branded.hidden = false;
    };
    document.head.append(script);
  }
  branded.addEventListener('submit', async event => {
    event.preventDefault();
    if (!challengeToken || !sender.value.trim()) {
      shareStatus.textContent = 'Enter your name and complete the verification before sending.';
      return;
    }
    const button = event.submitter;
    button.disabled = true;
    try {
      const result = await fetch('/api/share/email', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: shareKey, token: challengeToken, sender: sender.value, note: note.value, recipient: branded.elements.recipient.value })
      });
      const response = await result.json();
      if (!result.ok || !response.ok) throw new Error(response.message || 'Email unavailable.');
      shareStatus.textContent = 'Your email was accepted for delivery.';
      branded.reset();
    } catch (error) {
      shareStatus.textContent = error.message;
    } finally {
      button.disabled = false;
      challengeToken = null;
      window.turnstile?.reset(challenge);
    }
  });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(recipientLink());
      shareStatus.textContent = 'Link copied.';
    } catch {
      shareStatus.textContent = recipientLink();
    }
  });
  download.addEventListener('click', async event => {
    event.preventDefault();
    if (download.hidden || download.dataset.busy) return;
    download.dataset.busy = 'true';
    shareStatus.textContent = 'Preparing your audio download…';
    const { audioUrl, title, audioType } = shareMessage;
    try {
      const response = await fetch(audioUrl);
      if (!response.ok) throw new Error('Download failed');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = title.replace(/[^a-z0-9-]+/gi, '-') + (/m4a|mp4/.test(audioType || '') || /\.m4a(?:\?|$)/i.test(audioUrl) ? '.m4a' : '.mp3');
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      shareStatus.textContent = 'Download started.';
    } catch {
      const link = document.createElement('a');
      link.href = audioUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Open audio to save it';
      shareStatus.replaceChildren('The audio host did not allow a direct download. ', link);
    } finally {
      delete download.dataset.busy;
    }
  });
  shareDialog.addEventListener('close', () => {
    shareAudio.pause();
    shareAudio.removeAttribute('src');
    shareAudio.load();
  });
  document.addEventListener('play', event => {
    if (!(event.target instanceof HTMLAudioElement)) return;
    for (const audio of document.querySelectorAll('audio')) if (audio !== event.target) audio.pause();
  }, true);

}

async function initializePublicContent() {
  const home = document.getElementById('homepage');
  const internal = document.getElementById('pagePanel');
  if (!home || !internal) return;
  let response;
  try {
    const result = await fetch('/api/studio/public');
    if (!result.ok) return;
    response = await result.json();
    if (!Array.isArray(response.items)) return;
  } catch { return; }
  function display(root, page, type, heading) {
    if (!page || root.querySelector(`[data-studio-content="${type}"]`)) return;
    const records = response.items.filter(item => {
      if (item.type !== type) return false;
      if (item.page) return item.page === page;
      return type === 'announcement' ? page === 'home' : ['events', 'groups'].includes(page);
    });
    if (!records.length) return;
    const section = document.createElement('section');
    section.className = 'bm-public-list';
    section.dataset.studioContent = type;
    const title = document.createElement('h2');
    title.textContent = heading;
    section.append(title);
    for (const item of records) {
      const row = document.createElement('article');
      row.id = 'studio-' + item.id;
      const headline = document.createElement('h3');
      headline.textContent = item.title;
      const description = document.createElement('p');
      description.textContent = item.description;
      row.append(headline);
      if (item.start) {
        const dates = document.createElement('p');
        const eventTime = value => new Date(value).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short' });
        dates.textContent = [eventTime(item.start) + ' – ' + eventTime(item.end) + ' Pacific', item.location].filter(Boolean).join(' · ');
        row.append(dates);
      }
      row.append(description);
      if (item.registrationUrl) {
        const link = document.createElement('a');
        link.href = item.registrationUrl;
        link.textContent = type === 'event' ? 'Event information and registration' : 'Learn more';
        row.append(link);
      }
      section.append(row);
    }
    root.append(section);
    const sharedItem = document.getElementById(location.hash.slice(1));
    if (sharedItem && section.contains(sharedItem)) sharedItem.scrollIntoView();
  }
  function displayPage(root, page) {
    display(root, page, 'announcement', 'Announcements');
    display(root, page, 'event', 'Upcoming BayMarin events');
  }
  displayPage(home, 'home');
  const displayInternalPage = () => displayPage(internal, internal.dataset.page);
  new MutationObserver(displayInternalPage).observe(internal, { childList: true });
  displayInternalPage();
}
initializePublicContent();
