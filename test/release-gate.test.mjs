import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, at } from './helpers/d1.mjs';
import { approve, checkProductionPush, safeEqual } from '../src/release-gate.js';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const NOW = at('2026-03-10T11:00:00Z');
const setup = () => { const db = createDb(); return { db, env: { DB: db, APPROVAL_SECRET: 'test-secret' } }; };
const alerts = (db) => db.raw.prepare("SELECT COUNT(*) n FROM inbox WHERE source = 'alert'").get().n;

test('an approved commit passes', async () => {
  const { db, env } = setup();
  await approve(env, { repo: 'example/agent-hub', sha: SHA, approvedBy: 'owner' }, NOW);
  assert.deepEqual(await checkProductionPush(env, { repo: 'example/agent-hub', sha: SHA }, NOW), { allowed: true });
  assert.equal(alerts(db), 0);
});

test('repository names are matched case-insensitively', async () => {
  const { env } = setup();
  await approve(env, { repo: 'example/agent-hub', sha: SHA, approvedBy: 'owner' }, NOW);
  assert.equal((await checkProductionPush(env, { repo: 'Example/Agent-Hub', sha: SHA }, NOW)).allowed, true);
});

test('an unapproved commit is blocked and reported once', async () => {
  const { db, env } = setup();
  const first = await checkProductionPush(env, { repo: 'example/agent-hub', sha: OTHER }, NOW);
  const again = await checkProductionPush(env, { repo: 'example/agent-hub', sha: OTHER }, NOW + 1000);

  assert.equal(first.allowed, false);
  assert.equal(first.alerted, true);
  assert.match(first.reason, /never approved/);
  assert.equal(again.alerted, false, 'a redelivered webhook does not alert twice');
  assert.equal(alerts(db), 1);
});

test('a row written straight into the database approves nothing', async () => {
  const { db, env } = setup();
  db.raw.prepare('INSERT INTO approvals (repo, sha, approved_by, approved_at, signature) VALUES (?, ?, ?, ?, ?)')
    .run('example/agent-hub', SHA, 'owner', '2026-03-10 11:00:00', 'f'.repeat(64));

  const result = await checkProductionPush(env, { repo: 'example/agent-hub', sha: SHA }, NOW);

  assert.equal(result.allowed, false);
  assert.match(result.reason, /no valid signature/);
});

test('an approval cannot be moved to another commit', async () => {
  const { db, env } = setup();
  const { signature } = await approve(env, { repo: 'example/agent-hub', sha: SHA, approvedBy: 'owner' }, NOW);
  db.raw.prepare('INSERT INTO approvals (repo, sha, approved_by, approved_at, signature) VALUES (?, ?, ?, ?, ?)')
    .run('example/agent-hub', OTHER, 'owner', '2026-03-10 11:00:00', signature);

  assert.equal((await checkProductionPush(env, { repo: 'example/agent-hub', sha: OTHER }, NOW)).allowed, false);
});

test('an approval signed with another secret is rejected', async () => {
  const { db, env } = setup();
  await approve({ DB: db, APPROVAL_SECRET: 'someone-else' }, { repo: 'example/agent-hub', sha: SHA, approvedBy: 'owner' }, NOW);
  assert.equal((await checkProductionPush(env, { repo: 'example/agent-hub', sha: SHA }, NOW)).allowed, false);
});

test('deleting the production branch and forced pushes are reported', async () => {
  const { env } = setup();
  assert.match((await checkProductionPush(env, { repo: 'example/agent-hub', deleted: true }, NOW)).reason, /deleted/);
  assert.match((await checkProductionPush(env, { repo: 'example/agent-hub', sha: OTHER, forced: true }, NOW)).reason, /forced push/);
});

test('approve refuses short commit ids and a missing secret', async () => {
  const { db, env } = setup();
  await assert.rejects(approve(env, { repo: 'example/agent-hub', sha: 'abc123', approvedBy: 'owner' }, NOW), /40-character/);
  await assert.rejects(approve({ DB: db }, { repo: 'example/agent-hub', sha: SHA, approvedBy: 'owner' }, NOW), /not configured/);
});

test('safeEqual', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual('abc', undefined), false);
});
