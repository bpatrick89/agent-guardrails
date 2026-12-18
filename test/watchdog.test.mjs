import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, at } from './helpers/d1.mjs';
import { runWatchdog } from '../src/watchdog.js';
import { isQuiet, localTime } from '../src/time.js';

const config = {
  timeZone: 'Europe/Vienna',
  heartbeatLimits: { 'build-server': 15 },
  budgets: [{ name: 'search-model', service: 'search-model', period: 'month', cap: 10, unit: 'EUR' }],
  budgetWarnAt: 0.8,
  quietHours: { from: 22, until: 7 },
};

const NOON = at('2026-03-10T11:00:00Z'); // 12:00 in Vienna
const count = (db, sql) => db.raw.prepare(sql).get().n;

function setup({ pushes } = {}) {
  const db = createDb();
  const env = { DB: db };
  if (pushes) {
    env.PUSH_URL = 'https://push.example/topic';
    globalThis.fetch = async (_url, init) => { pushes.push(init.headers.Priority); return { ok: true }; };
  }
  return { db, env };
}

const heartbeat = (db, worker, seenAt, muted = 0) =>
  db.raw.prepare('INSERT INTO heartbeats (worker, seen_at, muted) VALUES (?, ?, ?)').run(worker, seenAt, muted);

test('expired leases are released, live ones are kept', async () => {
  const { db, env } = setup();
  const insert = db.raw.prepare("INSERT INTO tasks (title, status, worker, lease_until, updated_at) VALUES (?, 'in_progress', 'agent-a', ?, '2026-03-10 10:00:00')");
  insert.run('stuck', '2026-03-10 10:30:00');
  insert.run('running', '2026-03-10 11:30:00');
  heartbeat(db, 'build-server', '2026-03-10 10:58:00');

  const report = await runWatchdog(env, NOON, config);

  assert.equal(report.leasesReleased, 1);
  assert.deepEqual(db.raw.prepare('SELECT title, status, worker FROM tasks ORDER BY id').all().map((r) => ({ ...r })), [
    { title: 'stuck', status: 'open', worker: null },
    { title: 'running', status: 'in_progress', worker: 'agent-a' },
  ]);
});

test('a silent worker raises exactly one alert per outage', async () => {
  const pushes = [];
  const { db, env } = setup({ pushes });
  heartbeat(db, 'build-server', '2026-03-10 10:00:00'); // 60 minutes ago

  const first = await runWatchdog(env, NOON, config);
  const second = await runWatchdog(env, NOON + 60_000, config);

  assert.deepEqual(first.silent, ['build-server']);
  assert.equal(first.alerts, 1);
  assert.equal(second.alerts, 0, 'the same outage is not reported twice');
  assert.equal(count(db, "SELECT COUNT(*) n FROM inbox WHERE source = 'alert'"), 1);
  assert.deepEqual(pushes, ['high']);
});

test('a worker that never reported is flagged', async () => {
  const { db, env } = setup();
  const report = await runWatchdog(env, NOON, config);
  assert.deepEqual(report.silent, ['build-server']);
  assert.match(db.raw.prepare('SELECT body FROM inbox').get().body, /No heartbeat has ever/);
});

test('a muted worker stays quiet, and the mute lifts itself on recovery', async () => {
  const { db, env } = setup();
  heartbeat(db, 'build-server', '2026-03-10 09:00:00', 1);

  const during = await runWatchdog(env, NOON, config);
  assert.equal(during.alerts, 0);

  db.raw.prepare("UPDATE heartbeats SET seen_at = '2026-03-10 11:04:00' WHERE worker = 'build-server'").run();
  await runWatchdog(env, NOON + 5 * 60_000, config);
  assert.equal(db.raw.prepare("SELECT muted FROM heartbeats WHERE worker = 'build-server'").get().muted, 0);
});

test('recovery after an outage is reported once', async () => {
  const { db, env } = setup();
  heartbeat(db, 'build-server', '2026-03-10 10:00:00');
  await runWatchdog(env, NOON, config);

  db.raw.prepare("UPDATE heartbeats SET seen_at = '2026-03-10 11:09:00' WHERE worker = 'build-server'").run();
  await runWatchdog(env, NOON + 10 * 60_000, config);
  await runWatchdog(env, NOON + 11 * 60_000, config);

  assert.equal(count(db, "SELECT COUNT(*) n FROM inbox WHERE source = 'recovered'"), 1);
});

test('budget: warns at 80 %, alerts at 100 %, each level once per month', async () => {
  const pushes = [];
  const { db, env } = setup({ pushes });
  heartbeat(db, 'build-server', '2026-03-10 10:58:00');
  const cost = (amount, when) => db.raw.prepare("INSERT INTO costs (service, amount, created_at) VALUES ('search-model', ?, ?)").run(amount, when);

  cost(7.9, '2026-03-05 08:00:00');
  assert.deepEqual((await runWatchdog(env, NOON, config)).budgets, [], 'below the threshold');

  cost(0.1, '2026-03-10 09:00:00'); // exactly 80 %
  assert.deepEqual((await runWatchdog(env, NOON, config)).budgets, ['search-model:80']);
  assert.deepEqual((await runWatchdog(env, NOON, config)).budgets, [], 'not repeated');

  cost(2.5, '2026-03-10 10:00:00');
  assert.deepEqual((await runWatchdog(env, NOON, config)).budgets, ['search-model:100']);
  assert.deepEqual(pushes, ['default', 'default']);
});

test('budget: last month does not count towards this month', async () => {
  const { db, env } = setup();
  heartbeat(db, 'build-server', '2026-03-10 10:58:00');
  db.raw.prepare("INSERT INTO costs (service, amount, created_at) VALUES ('search-model', 50, '2026-02-20 08:00:00')").run();
  assert.deepEqual((await runWatchdog(env, NOON, config)).budgets, []);
});

test('budget warnings do not push during quiet hours, outages still do', async () => {
  const pushes = [];
  const { db, env } = setup({ pushes });
  const night = at('2026-03-10T22:30:00Z'); // 23:30 in Vienna
  heartbeat(db, 'build-server', '2026-03-10 20:00:00');
  db.raw.prepare("INSERT INTO costs (service, amount, created_at) VALUES ('search-model', 9, '2026-03-10 12:00:00')").run();

  const report = await runWatchdog(env, night, config);

  assert.deepEqual(report.budgets, ['search-model:80'], 'the warning is still recorded');
  assert.deepEqual(pushes, ['high'], 'only the outage pushed');
});

test('one failing step does not stop the others', async () => {
  const { db, env } = setup();
  db.raw.exec('DROP TABLE costs');
  heartbeat(db, 'build-server', '2026-03-10 10:00:00');

  const report = await runWatchdog(env, NOON, config);

  assert.equal(report.errors.length, 1);
  assert.match(report.errors[0], /^budgets:/);
  assert.equal(report.alerts, 1, 'the heartbeat check still ran');
  assert.ok(db.raw.prepare("SELECT 1 FROM heartbeats WHERE worker = 'watchdog'").get(), 'own heartbeat written');
});

test('time: quiet hours span midnight and follow daylight saving time', () => {
  const quiet = { from: 22, until: 7 };
  assert.equal(isQuiet(at('2026-01-15T21:30:00Z'), 'Europe/Vienna', quiet), true);  // 22:30 CET
  assert.equal(isQuiet(at('2026-01-15T05:30:00Z'), 'Europe/Vienna', quiet), true);  // 06:30 CET
  assert.equal(isQuiet(at('2026-01-15T12:00:00Z'), 'Europe/Vienna', quiet), false);
  assert.equal(localTime(at('2026-01-15T12:00:00Z'), 'Europe/Vienna').hour, 13);    // winter, UTC+1
  assert.equal(localTime(at('2026-07-15T12:00:00Z'), 'Europe/Vienna').hour, 14);    // summer, UTC+2
});
