'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const { Script } = require('node:vm');
const firebase = require('../firebase.json');
const root = new URL('../' + firebase.hosting.public + '/', 'file://' + __filename);

test('all inline public scripts parse and referenced local assets exist', () => {
  for (const path of ['index.html', 'prayer-support.html', 'media/index.html', 'media-team/index.html']) {
    const html = readFileSync(new URL(path, root), 'utf8');
    for (const [, attributes, code] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (!/\b(?:type|src)=/.test(attributes)) new Script(code, { filename: path });
    }
    for (const [, file] of html.matchAll(/(?:src|url\()\s*=?\s*['"]?\/?(assets\/[\w.-]+\.(?:js|css|svg|png|jpe?g|webp|mp4|webm))/gi)) {
      assert.ok(existsSync(new URL(file, root)), file);
    }
  }
});

test('private routes stay ahead of the public catch-all and Studio has two submission actions', () => {
  assert.equal(firebase.hosting.rewrites.at(-1).source, '**');
  for (const privateRoute of ['/admin{,/**}', '/updates{,/**}']) {
    assert.equal(firebase.hosting.rewrites.find(rule => rule.source === privateRoute).destination, '/studio/index.html');
    assert.match(firebase.hosting.headers.find(rule => rule.source === privateRoute).headers[0].value, /noindex/);
  }
  const studio = readFileSync(new URL('studio/index.html', root), 'utf8');
  assert.deepEqual([...studio.matchAll(/name="channel"[^>]*>([^<]+)/g)].map(value => value[1]), ['Submit My Update', 'Send to Blue Group Media']);
});

test('Firebase handlers export and load without accessing live credentials', () => {
  const handlers = require('../functions');
  for (const name of ['submitForm', 'studioApi', 'processStudio', 'latestMessage', 'sermonFeed', 'listGroupEvents', 'sermonShare']) {
    assert.equal(typeof handlers[name], 'function', name);
  }
});

test('legacy deployment entry points are manual and restricted to main', () => {
  for (const name of ['deploy-contact-forms.yml', 'deploy-sermon-backend.yml', 'firebase-group-events.yml']) {
    const workflow = readFileSync(new URL('../.github/workflows/' + name, 'file://' + __filename), 'utf8');
    assert.match(workflow, /on:\n\s+workflow_dispatch:/, name);
    assert.doesNotMatch(workflow, /\n {2}push:/, name);
    assert.match(workflow, /github\.ref == 'refs\/heads\/main'/, name);
  }
});
