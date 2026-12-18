import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './helpers/d1.mjs';
import { handleWebhook, knownRepo } from '../src/webhook.js';
import { approve, hmacHex } from '../src/release-gate.js';

const SHA = 'c'.repeat(40);
const config = { guardedRepos: ['example/agent-hub'], productionRef: 'refs/heads/live' };
const setup = () => { const db = createDb(); return { db, env: { DB: db, APPROVAL_SECRET: 'approval', WEBHOOK_SECRET: 'hook' } }; };
const alerts = (db) => db.raw.prepare('SELECT COUNT(*) n FROM inbox').get().n;

async function deliver(env, event, { secret = 'hook', type = 'push', method = 'POST' } = {}) {
  const body = JSON.stringify(event);
  const headers = { 'x-github-event': type, 'x-hub-signature-256': 'sha256=' + (await hmacHex(secret, body)) };
  const res = await handleWebhook(new Request('https://hub.example/webhook/github', { method, headers, body: method === 'POST' ? body : undefined }), env, config);
  return { status: res.status, data: await res.json() };
}

const pushEvent = (over = {}) => ({ ref: 'refs/heads/live', after: SHA, repository: { full_name: 'example/agent-hub' }, ...over });

test('a correctly signed push of an approved commit is allowed', async () => {
  const { db, env } = setup();
  await approve(env, { repo: 'example/agent-hub', sha: SHA, approvedBy: 'owner' });
  const { status, data } = await deliver(env, pushEvent());
  assert.equal(status, 200);
  assert.equal(data.allowed, true);
  assert.equal(alerts(db), 0);
});

test('a push of an unapproved commit raises an alert', async () => {
  const { db, env } = setup();
  const { data } = await deliver(env, pushEvent());
  assert.equal(data.allowed, false);
  assert.equal(alerts(db), 1);
});

test('a wrong signature is rejected before the event is read', async () => {
  const { db, env } = setup();
  const { status, data } = await deliver(env, pushEvent(), { secret: 'attacker' });
  assert.equal(status, 401);
  assert.equal(data.error, 'bad_signature');
  assert.equal(alerts(db), 0);
});

test('unknown repositories, forks, other branches and other events are ignored', async () => {
  const { db, env } = setup();
  assert.equal((await deliver(env, pushEvent({ repository: { full_name: 'stranger/agent-hub' } }))).data.ignored, 'repository');
  assert.equal((await deliver(env, pushEvent({ repository: { full_name: 'example/agent-hub', fork: true } }))).data.ignored, 'repository');
  assert.equal((await deliver(env, pushEvent({ ref: 'refs/heads/main' }))).data.ignored, 'branch');
  assert.equal((await deliver(env, pushEvent(), { type: 'issues' })).data.ignored, 'event');
  assert.equal(alerts(db), 0);
});

test('mixed-case names resolve to the allow-listed spelling', async () => {
  const { env } = setup();
  await approve(env, { repo: 'example/agent-hub', sha: SHA, approvedBy: 'owner' });
  const { data } = await deliver(env, pushEvent({ after: SHA.toUpperCase(), repository: { full_name: 'Example/Agent-Hub' } }));
  assert.equal(data.repo, 'example/agent-hub');
  assert.equal(data.allowed, true);
  assert.equal(knownRepo('EXAMPLE/AGENT-HUB', config), 'example/agent-hub');
});

test('only POST is accepted, and a missing secret fails closed', async () => {
  const { db, env } = setup();
  assert.equal((await deliver(env, pushEvent(), { method: 'GET' })).status, 405);
  assert.equal((await deliver({ DB: db }, pushEvent())).status, 503);
});
