import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {
  getAuth, connectAuthEmulator, signInWithEmailAndPassword, signInWithPopup, GoogleAuthProvider,
  setPersistence, browserLocalPersistence, browserSessionPersistence, onAuthStateChanged,
  sendPasswordResetEmail, sendEmailVerification, signOut, updatePassword, reauthenticateWithCredential,
  EmailAuthProvider
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';

const $ = id => document.getElementById(id);
const content = $('content');
let auth;
let profile;
let tab = 'dashboard';
let key = 'baymarin';
let view = 0;
const query = new URLSearchParams(location.search);
const accountAccess = {
  setup: {
    title: 'Set up your account',
    details: 'Use the email address on your staff invitation. We’ll email you a link to choose a password. You can also sign in with Google using that email address.',
    button: 'Send setup link',
    confirmation: 'If your account is ready to set up, a link will arrive in your inbox. If you still need an invitation, contact your BayMarin Studio administrator.'
  },
  reset: {
    title: 'Reset your password',
    details: 'Enter the email address you use to sign in. We’ll email you a password reset link.',
    button: 'Send reset link',
    confirmation: 'If an account uses this email address, a reset link will arrive in your inbox.'
  }
};
let accessMode = Object.hasOwn(accountAccess, query.get('access')) ? query.get('access') : null;
const statuses = {
  received: 'Received', reviewing: 'Reviewing Request', additional: 'Additional Information Needed',
  preparing: 'Preparing Proposed Update', approval: 'Awaiting BGM Approval', approved: 'Approved',
  scheduled: 'Scheduled', development: 'In Development', publishing: 'Publishing',
  verifying: 'Verifying', completed: 'Completed', declined: 'Unable to Complete'
};
const formatDate = value => value ? new Date(value).toLocaleString() : '';
function status(message = '') { $('status').textContent = message; }
function el(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(label, handler, secondary = true) {
  const node = el('button', label, secondary ? 'secondary' : '');
  node.type = 'button';
  node.addEventListener('click', () => busy(node, handler));
  return node;
}
function anchor(label, url, className = '') {
  const node = el('a', label, className);
  node.href = url;
  return node;
}
function selectOptions(node, pairs) {
  node.replaceChildren(...pairs.map(([value, label]) => new Option(label, value)));
}
function field(label, name, type = 'text', required = false) {
  const wrapper = el('label', label);
  const input = document.createElement(type === 'select' ? 'select' : 'input');
  if (type !== 'select') input.type = type;
  input.name = name;
  input.required = required;
  wrapper.append(input);
  return wrapper;
}
function section(title) {
  const root = document.createElement('section');
  root.append(el('h1', title));
  return root;
}
async function busy(control, fn) {
  if (control) control.disabled = true;
  status();
  try { await fn(); }
  catch (error) { status(error.message || 'Something went wrong. Please try again.'); }
  finally { if (control) control.disabled = false; }
}
async function api(route, { data, file, params, binary = false } = {}) {
  const url = '/api/studio/' + route + '?' + new URLSearchParams({ tenant: key, ...params });
  const headers = { Authorization: 'Bearer ' + await auth.currentUser.getIdToken() };
  if (data) headers['Content-Type'] = 'application/json';
  if (file) {
    headers['Content-Type'] = file.type || 'application/octet-stream';
    headers['X-File-Name'] = encodeURIComponent(file.name);
  }
  const response = await fetch(url, { method: data || file ? 'POST' : 'GET', headers, body: file || (data && JSON.stringify(data)) });
  if (binary && response.ok) return response.blob();
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message || 'Website Studio could not complete this request.');
  return result;
}
function voice(control, target, feedback) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    control.hidden = true;
    return;
  }
  control.addEventListener('click', () => {
    const speech = new Recognition();
    speech.lang = 'en-US';
    speech.continuous = true;
    const prior = target.value;
    control.disabled = true;
    feedback.textContent = 'Listening. Dictation may be processed by your browser’s speech service.';
    speech.onresult = event => {
      const words = Array.from(event.results).map(result => result[0].transcript).join(' ');
      target.value = [prior.trim(), words].filter(Boolean).join(' ').slice(0, 6000);
    };
    speech.onerror = () => { feedback.textContent = 'Dictation was unavailable. You can type or use your device’s keyboard dictation.'; };
    speech.onend = () => {
      clearTimeout(stop);
      control.disabled = false;
      if (feedback.textContent.startsWith('Listening')) feedback.textContent = 'Review or edit the transcript before sending.';
    };
    const stop = setTimeout(() => speech.stop(), 30_000);
    try { speech.start(); }
    catch {
      clearTimeout(stop);
      control.disabled = false;
      feedback.textContent = 'Dictation could not start.';
    }
  });
}
function iso(value) { return value ? new Date(value).toISOString() : null; }
function localDate(value) {
  if (!value) return '';
  const local = new Date(value);
  return new Date(local.getTime() - local.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function draft(data) {
  return { title: data.title, description: data.description, location: data.eventLocation,
    registrationUrl: data.registrationUrl, ministry: data.ministry, start: iso(data.start), end: iso(data.end) };
}
function proposalFields(root, type, values = {}) {
  root.hidden = type === 'website';
  root.replaceChildren();
  if (root.hidden) return;
  root.append($('proposal-template').content.cloneNode(true));
  root.querySelector('[data-event-fields]').hidden = type !== 'event';
  for (const input of root.querySelectorAll('input, textarea')) {
    if (input.type === 'datetime-local') input.value = localDate(values[input.name]);
    else input.value = (input.name === 'eventLocation' ? values.location : values[input.name]) || '';
  }
}
async function uploadFiles(files) {
  const selected = Array.from(files);
  if (selected.length > 6 || selected.some(file => file.size > 8 * 1024 * 1024)) throw new Error('Select up to six files, 8 MB each.');
  const ids = [];
  for (const [index, file] of selected.entries()) {
    status(`Uploading ${index + 1} of ${selected.length}…`);
    const result = await api('upload', { file, params: { file: crypto.randomUUID() } });
    ids.push(result.id);
  }
  return ids;
}
async function renderUpdate(root, type = 'website') {
  root.append($('update-template').content.cloneNode(true));
  const form = root.querySelector('#update-form');
  form.elements.type.value = type;
  selectOptions(form.elements.location, profile.locations.map(location => [location, location]));
  form.elements.location.value = type === 'event' && profile.locations.includes('Events') ? 'Events' : profile.locations.at(-1);
  const options = form.querySelector('#update-options');
  options.open = type !== 'website';
  const sync = () => proposalFields(form.querySelector('#proposal'), form.elements.type.value);
  form.elements.type.addEventListener('change', sync);
  sync();
  voice(form.querySelector('[data-dictate]'), form.elements.details, form.querySelector('.voice-feedback'));
  const submissionId = crypto.randomUUID();
  let attached;
  form.elements.files.addEventListener('change', () => { attached = null; });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const control = event.submitter;
    busy(control, async () => {
      const submit = [...form.querySelectorAll('button[type=submit]')];
      const values = Object.fromEntries(new FormData(form));
      submit.forEach(node => { node.disabled = true; });
      try {
        const library = [...form.elements.library.selectedOptions].map(option => option.value);
        if (library.length + form.elements.files.files.length > 6) throw new Error('Attach no more than six files.');
        attached ??= await uploadFiles(form.elements.files.files);
        const result = await api('request', { data: {
          id: submissionId, type: values.type, channel: control?.value || 'studio', details: values.details,
          location: values.location, requestedAt: iso(values.requestedAt), expiresAt: iso(values.expiresAt),
          supportingUrl: values.supportingUrl, files: [...attached, ...library], proposal: draft(values)
        } });
        try {
          await show('history', result.requestId);
          status('Your request was received. Follow it in Recent Updates.');
        } catch {
          const receipt = section('Your request was received.');
          receipt.append(el('p', 'Open Recent Updates to check its status.'),
            button('Open Recent Updates', () => show('history')));
          if (root.isConnected) root.replaceChildren(receipt);
        }
      } finally {
        submit.forEach(node => { node.disabled = false; });
      }
    });
  });
  const library = form.elements.library;
  let libraryLoaded = false;
  options.addEventListener('toggle', async () => {
    if (!options.open || libraryLoaded) return;
    libraryLoaded = true;
    try {
      const { items } = await api('assets');
      selectOptions(library, items.filter(asset => asset.approved).map(asset => [asset.id, asset.name]));
    } catch {
      libraryLoaded = false;
    }
  });
}
function requestCard(record) {
  const card = el('article');
  card.append(el('h3', record.draft?.title || record.summary),
    el('p', [statuses[record.status], record.location, formatDate(record.createdAt)].join(' · ')),
    button('Open request', () => show('history', record.id)));
  return card;
}
async function downloadAsset(asset, preview) {
  const file = await api('file', { params: { file: asset.id }, binary: true });
  const url = URL.createObjectURL(file);
  if (preview && asset.mime?.startsWith('image/')) {
    const img = el('img', '', 'media-preview');
    img.alt = asset.name;
    img.onload = () => URL.revokeObjectURL(url);
    img.onerror = img.onload;
    img.src = url;
    preview.replaceChildren(img);
    return;
  }
  const link = anchor(asset.name, url);
  link.download = asset.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
function proposalPreview(data, heading) {
  const preview = el('div', '', 'preview');
  preview.append(el('h3', heading));
  if (!data?.title) {
    preview.append(el('p', 'No published content.'));
    return preview;
  }
  preview.append(el('h4', data.title), el('p', data.description, 'prewrap'));
  if (data.start) preview.append(el('p', [formatDate(data.start), formatDate(data.end), data.location].join(' · ')));
  if (data.registrationUrl) preview.append(anchor('Registration or information', data.registrationUrl));
  return preview;
}
function reviewForm(record) {
  const form = el('form');
  const actions = [['reviewing', 'Reviewing Request'], ['preparing', 'Preparing Proposed Update'], ['additional', 'Request More Information'],
    ['approval', 'Save as Draft'], ['approved', 'Approve for Manual Work'], ['development', 'Assign for Manual Development'], ['declined', 'Decline Request']];
  if (record.draft) actions.unshift(['schedule', 'Approve and Publish or Schedule']);
  if (record.status === 'completed') actions.splice(0, actions.length, ['rollback', 'Restore Previous Version']);
  form.append(field('Action', 'action', 'select'), field('Notes to customer', 'message'),
    field('Estimated completion', 'estimate'), field('Publish at (leave blank to publish on the next run)', 'publishAt', 'datetime-local'),
    field('Expires at', 'expiresAt', 'datetime-local'));
  selectOptions(form.elements.action, actions);
  form.elements.estimate.value = record.estimate || '';
  form.elements.publishAt.value = localDate(record.requestedAt);
  form.elements.expiresAt.value = localDate(record.expiresAt);
  const proposal = el('fieldset');
  const preview = el('div');
  form.append(proposal, preview);
  proposalFields(proposal, record.type, record.draft);
  function syncPreview() {
    const selected = form.elements.action.value === 'schedule';
    proposal.hidden = !selected;
    form.elements.publishAt.closest('label').hidden = !selected;
    form.elements.expiresAt.closest('label').hidden = !selected;
    preview.replaceChildren(...(selected ? [
      el('p', 'Website page: ' + record.location),
      proposalPreview(draft(Object.fromEntries(new FormData(form))), 'Proposed website content')
    ] : []));
  }
  form.addEventListener('input', syncPreview);
  syncPreview();
  const save = el('button', 'Save review action');
  save.type = 'submit';
  form.append(save);
  form.onsubmit = event => {
    event.preventDefault();
    busy(save, async () => {
      const fields = Object.fromEntries(new FormData(form));
      await api('review', { data: { ...fields, id: record.id, proposal: draft(fields), publishAt: iso(fields.publishAt), expiresAt: iso(fields.expiresAt) } });
      await show('history', record.id);
      status('Review action saved.');
    });
  };
  return form;
}
async function displayRequest(root, id) {
  const record = await api('request', { params: { id } });
  const page = section(record.draft?.title || record.summary);
  page.append(button('Back to recent updates', () => show('history')),
    el('p', [statuses[record.status], record.name, record.role, record.location].join(' · ')),
    el('p', record.details, 'prewrap'));
  if (record.estimate) page.append(el('p', record.estimate));
  if (record.publishedLink) page.append(anchor('View website update', record.publishedLink));
  if (record.supportingUrl) page.append(anchor('Supporting link', record.supportingUrl));
  const files = el('div', '', 'actions');
  for (const asset of record.files) files.append(button(asset.name, () => downloadAsset(asset)));
  page.append(files);
  if (record.draft) page.append(proposalPreview(record.current, 'Currently on the website'), proposalPreview(record.draft, 'Requested content'));
  page.append(el('h2', 'Request history'));
  for (const entry of record.timeline) {
    const row = el('article');
    row.append(el('strong', statuses[entry.status]), el('p', entry.message, 'prewrap'), el('small', entry.actor + ' · ' + formatDate(entry.at)));
    page.append(row);
  }
  if (!['completed', 'declined'].includes(record.status)) {
    const form = el('form');
    const label = el('label', 'Reply or add information');
    const message = el('textarea');
    message.required = true;
    message.maxLength = 6000;
    label.append(message);
    const dictation = el('button', 'Dictate reply', 'secondary');
    dictation.type = 'button';
    const feedback = el('p', '', 'voice-feedback');
    feedback.setAttribute('role', 'status');
    voice(dictation, message, feedback);
    const reply = el('button', 'Add Reply');
    form.append(label, dictation, feedback, reply);
    form.onsubmit = event => {
      event.preventDefault();
      busy(reply, async () => {
        await api('comment', { data: { id, message: message.value } });
        await show('history', id);
      });
    };
    page.append(form);
  }
  if (profile.role === 'bgm' && !['declined', 'verifying', 'publishing'].includes(record.status)) {
    page.append(el('h2', 'Blue Group Media review'), reviewForm(record));
  }
  root.append(page);
}
async function requestList(root, type) {
  const { items } = await api('requests');
  const current = type ? items.filter(record => record.type === type) : items;
  const labels = { event: 'Events', announcement: 'Announcements' };
  const page = section(labels[type] || 'Recent Updates');
  if (type) page.append(button('Create ' + type, () => show('update', type), false));
  page.append(...current.map(requestCard));
  if (!current.length) page.append(el('p', 'No requests yet.'));
  root.append(page);
}
async function dashboard(root) {
  const { items } = await api('requests');
  const page = section('Welcome, ' + profile.name + '.');
  page.append(el('p', 'What would you like to update on your website today?'),
    button('Submit an Update', () => show('update'), false));
  const stats = el('div', '', 'stats');
  stats.append(...['additional', 'scheduled', 'completed'].map(key => el('span', items.filter(item => item.status === key).length + ' ' + statuses[key])));
  page.append(el('h2', 'Recent Activity'), stats, ...items.slice(0, 5).map(requestCard));
  root.append(page);
}
async function media(root) {
  const page = section('Media Library');
  const form = el('form');
  form.append(field('Upload a file', 'file', 'file', true));
  form.elements.file.accept = '.jpg,.jpeg,.png,.webp,.pdf,.docx,.pptx,.mp3,.m4a,.mp4';
  const upload = el('button', 'Upload File');
  form.append(upload);
  form.onsubmit = event => {
    event.preventDefault();
    busy(upload, async () => { await uploadFiles(form.elements.file.files); await show('media'); });
  };
  const { items } = await api('assets');
  const search = field('Search media by name, ministry or file type', 'search', 'search');
  const list = el('div');
  function render() {
    const query = search.lastChild.value.toLowerCase().trim();
    list.replaceChildren();
    for (const asset of items.filter(asset => [asset.name, asset.ministry, asset.mime].join(' ').toLowerCase().includes(query))) {
      const row = el('article');
      row.append(el('strong', asset.name), el('p', [asset.approved ? 'Approved for staff reuse' : 'Private', asset.ministry, formatDate(asset.createdAt)].filter(Boolean).join(' · ')));
      const preview = el('div');
      const actions = el('div', '', 'actions');
      actions.append(button('Download', () => downloadAsset(asset)));
      if (asset.mime.startsWith('image/')) actions.append(button('Preview', () => downloadAsset(asset, preview)));
      if (profile.role === 'bgm') actions.append(button(asset.approved ? 'Make private' : 'Approve for staff reuse', async () => {
        await api('approve-asset', { data: { id: asset.id, approved: !asset.approved } });
        await show('media');
      }));
      row.append(actions, preview);
      list.append(row);
    }
    if (!list.childElementCount) list.append(el('p', 'No matching files.'));
  }
  search.addEventListener('input', render);
  page.append(form, search, list);
  render();
  root.append(page);
}
function account(root) {
  const page = section('My Account');
  const form = el('form');
  form.append(field('Name', 'name', 'text', true), field('Phone', 'phone', 'tel'), field('Send request notifications', 'notify', 'checkbox'));
  form.elements.name.value = profile.name;
  form.elements.phone.value = profile.phone;
  form.elements.notify.checked = profile.notify;
  form.elements.notify.closest('label').className = 'check';
  const save = el('button', 'Save Profile');
  form.append(save);
  form.onsubmit = event => {
    event.preventDefault();
    busy(save, async () => {
      await api('profile', { data: { name: form.elements.name.value, phone: form.elements.phone.value, notify: form.elements.notify.checked } });
      profile = await api('profile');
      status('Profile saved.');
    });
  };
  page.append(el('p', profile.email), form, el('h2', 'Change Password'));
  const password = el('form');
  password.append(field('Current password', 'current', 'password', true), field('New password', 'next', 'password', true),
    field('Confirm new password', 'confirm', 'password', true));
  password.elements.current.autocomplete = 'current-password';
  password.elements.next.minLength = password.elements.confirm.minLength = 12;
  password.elements.next.autocomplete = password.elements.confirm.autocomplete = 'new-password';
  const change = el('button', 'Change Password');
  password.append(change);
  password.onsubmit = event => {
    event.preventDefault();
    busy(change, async () => {
      const { current, next, confirm } = password.elements;
      if (next.value !== confirm.value) throw new Error('The new passwords must match.');
      await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(profile.email, current.value));
      await updatePassword(auth.currentUser, next.value);
      password.reset();
      status('Password changed.');
    });
  };
  page.append(password);
  root.append(page);
}
async function registrations(root) {
  const page = section('Starting Point registrations');
  const { items } = await api('registrations');
  for (const item of items) {
    const row = el('article');
    row.append(el('strong', item.first + ' ' + item.last), el('p', [item.email, item.phone, item.preference, formatDate(item.createdAt), item.delivery].join(' · ')),
      el('p', item.message, 'prewrap'));
    page.append(row);
  }
  if (!items.length) page.append(el('p', 'No registrations yet.'));
  root.append(page);
}
async function members(root) {
  const page = section('Staff Access');
  const form = el('form');
  form.append(field('Full name', 'name', 'text', true), field('Email', 'email', 'email', true), field('Role', 'role', 'select'), field('Ministry', 'ministry'));
  selectOptions(form.elements.role, [['ministry', 'Ministry leader'], ['pastor', 'Lead pastor'], ['media', 'Media team'], ['admin', 'BayMarin staff administrator']]);
  const invite = el('button', 'Send Invitation');
  form.append(invite);
  form.onsubmit = event => {
    event.preventDefault();
    busy(invite, async () => {
      await api('invite', { data: Object.fromEntries(new FormData(form)) });
      await show('members');
      status('Invitation queued.');
    });
  };
  page.append(form);
  const { items } = await api('members');
  for (const item of items) {
    const row = el('article');
    row.append(el('strong', item.name), el('p', [item.email, item.role, item.ministry].filter(Boolean).join(' · ')),
      button(item.active ? 'Suspend workspace access' : 'Restore workspace access', async () => {
        await api('member', { data: { id: item.id, active: !item.active } });
        await show('members');
      }));
    page.append(row);
  }
  root.append(page);
}
async function show(next, id) {
  const sequence = ++view;
  const root = el('div');
  tab = next;
  for (const control of $('tabs').querySelectorAll('button')) control.setAttribute('aria-current', String(control.dataset.tab === tab));
  if (next === 'update') {
    const work = renderUpdate(root, id || 'website');
    content.replaceChildren(root);
    await work;
    return;
  }
  if (next === 'history' && id) await displayRequest(root, id);
  else if (next === 'history') await requestList(root);
  else if (next === 'events') await requestList(root, 'event');
  else if (next === 'announcements') await requestList(root, 'announcement');
  else if (next === 'media') await media(root);
  else if (next === 'account') account(root);
  else if (next === 'registrations') await registrations(root);
  else if (next === 'members') await members(root);
  else if (next === 'sermons') {
    const page = section('Messages (Sermons)');
    page.append(profile.mediaGrant ? anchor('Open Sermon Publishing', '/media/', 'button')
      : el('p', 'The sermon publishing workspace requires a BayMarin media publisher account.'));
    root.append(page, anchor('Browse public messages', '/?page=messages'));
  } else await dashboard(root);
  if (sequence === view) content.replaceChildren(root);
}
async function session(user) {
  $('signout').hidden = !user;
  $('login').hidden = !!user || !!accessMode;
  $('account-access').hidden = !!user || !accessMode;
  $('verify').hidden = !user || user.emailVerified;
  $('workspace').hidden = true;
  if (!user?.emailVerified) return;
  profile = await api('profile');
  if (profile.welcomePending) {
    api('welcome', { data: {} }).catch(() => {});
  }
  $('brand').textContent = profile.brand + ' Website Studio';
  $('tenant-label').hidden = profile.role !== 'bgm' || !profile.options.length;
  selectOptions($('tenant'), profile.options.map(item => [item.id, item.name]));
  $('tenant').value = key;
  $('tabs').querySelector('[data-tab=registrations]').hidden = !['pastor', 'admin', 'bgm'].includes(profile.role);
  $('tabs').querySelector('[data-tab=members]').hidden = profile.role !== 'bgm';
  $('workspace').hidden = false;
  const path = location.pathname;
  const adminRoutes = { updates: 'history', messages: 'sermons', events: 'events', media: 'media', announcements: 'announcements', account: 'account' };
  const request = query.get('request');
  const landing = profile.role === 'pastor' || path.startsWith('/updates') ? 'update' : 'dashboard';
  await show(request ? 'history' : adminRoutes[path.split('/')[2]] || landing, request);
}
const login = $('login-form');
const access = $('account-access-form');

function showAccountAccess(mode, focus = true) {
  accessMode = mode;
  status();
  $('login').hidden = !!mode;
  $('account-access').hidden = !mode;
  if (!mode) {
    if (access.elements.email.value) login.elements.email.value = access.elements.email.value;
    if (focus) login.elements.email.focus();
    return;
  }
  const options = accountAccess[mode];
  $('account-access-title').textContent = options.title;
  $('account-access-details').textContent = options.details;
  access.querySelector('[type=submit]').textContent = options.button;
  if (login.elements.email.value) access.elements.email.value = login.elements.email.value;
  login.elements.password.value = '';
  if (focus) $('account-access-title').focus();
}

$('account-setup').onclick = () => showAccountAccess('setup');
$('recover').onclick = () => showAccountAccess('reset');
$('back-to-sign-in').onclick = () => showAccountAccess(null);
if (accessMode) showAccountAccess(accessMode, false);

async function initialize() {
  const response = await fetch('/__/firebase/init.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('Firebase sign-in configuration is unavailable.');
  const config = await response.json();
  const demo = config.projectId.startsWith('demo-');
  if (demo && !['localhost', '127.0.0.1'].includes(location.hostname)) {
    $('auth-preview').hidden = false;
    for (const input of document.querySelectorAll('#login-form input, #account-access-form input')) input.disabled = true;
    return;
  }
  auth = getAuth(initializeApp(config));
  if (demo) connectAuthEmulator(auth, 'http://' + location.hostname + ':9099');
  onAuthStateChanged(auth, user => busy(null, () => session(user)));
  const emailAction = { url: new URL('/admin', location.origin).href };
  const persistence = () => setPersistence(auth, login.elements.remember.checked ? browserLocalPersistence : browserSessionPersistence);
  login.onsubmit = event => {
    event.preventDefault();
    busy(event.submitter, async () => {
      await persistence();
      try { await signInWithEmailAndPassword(auth, login.elements.email.value, login.elements.password.value); }
      catch { throw new Error('Sign-in failed. Check your email and password or reset your password.'); }
    });
  };
  $('google').onclick = () => busy($('google'), async () => {
    await persistence();
    await signInWithPopup(auth, new GoogleAuthProvider());
  });
  access.onsubmit = event => {
    event.preventDefault();
    const mode = accessMode;
    busy(event.submitter, async () => {
      try { await sendPasswordResetEmail(auth, access.elements.email.value.trim(), emailAction); }
      catch (error) {
        if (error.code !== 'auth/user-not-found') {
          throw new Error('We couldn’t send the link. Please try again shortly.');
        }
      }
      if (accessMode === mode) status(accountAccess[mode].confirmation);
    });
  };
  for (const control of document.querySelectorAll('[data-auth-action]')) control.disabled = false;
  $('send-verification').onclick = () => busy($('send-verification'), async () => {
    await sendEmailVerification(auth.currentUser, emailAction);
    status('Check your inbox for a verification link.');
  });
  $('check-verification').onclick = () => busy($('check-verification'), async () => {
    await auth.currentUser.reload();
    await auth.currentUser.getIdToken(true);
    if (!auth.currentUser.emailVerified) throw new Error('Your email has not been verified yet.');
    await session(auth.currentUser);
  });
  $('signout').onclick = () => busy($('signout'), async () => { await signOut(auth); content.replaceChildren(); });
  $('tabs').onclick = event => {
    const target = event.target.closest('[data-tab]');
    if (target) busy(target, () => show(target.dataset.tab));
  };
  $('tenant').onchange = () => busy($('tenant'), async () => {
    key = $('tenant').value;
    await session(auth.currentUser);
  });
}
initialize().catch(error => status(error.message));
