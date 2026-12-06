'use strict';

const details = new URLSearchParams(location.hash.slice(1));
const sender = details.get('from')?.trim().slice(0, 80);
const message = details.get('note')?.trim().slice(0, 500);
const audio = document.querySelector('audio');
if (sender) {
  const from = document.getElementById('from');
  from.textContent = sender + ' thought this message might encourage you today.';
  from.hidden = false;
}
if (message) {
  const note = document.getElementById('note');
  note.textContent = message;
  note.hidden = false;
}
document.getElementById('listen').addEventListener('click', () => {
  audio.play().catch(() => audio.focus());
});
const download = document.getElementById('download');
download?.addEventListener('click', async event => {
  event.preventDefault();
  const status = document.getElementById('download-status');
  status.textContent = 'Preparing download…';
  try {
    const response = await fetch(download.href);
    if (!response.ok) throw new Error('Download unavailable');
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = document.querySelector('h1').textContent.replace(/[^a-z0-9-]+/gi, '-') +
      (/\.m4a(?:\?|$)/i.test(download.href) ? '.m4a' : '.mp3');
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    status.textContent = 'Download started.';
  } catch {
    const fallback = document.createElement('a');
    fallback.href = download.href;
    fallback.textContent = 'Open audio to save it';
    fallback.target = '_blank';
    fallback.rel = 'noopener noreferrer';
    status.replaceChildren(fallback);
  }
});
