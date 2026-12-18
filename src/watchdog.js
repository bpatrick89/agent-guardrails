// Watchdog: a scheduled job with no model calls and no running cost.
//
// It only reports. Decisions stay with a human:
//   1. Release expired task leases so stuck work becomes available again.
//   2. Check worker heartbeats and raise one alert per outage.
//   3. Compare spend against budget caps (warn at 80 %, alert at 100 %).
//   4. Write its own heartbeat so the workers can watch the watchdog.
//
// Each step is isolated. If one fails, the others still run and the failure
// is listed in the report instead of aborting the job.

import { config as defaults } from './config.js';
import { utc, ageMinutes, localTime, isQuiet } from './time.js';
import { reportOnce, push } from './inbox.js';

const message = (e) => String((e && e.message) || e).slice(0, 200);

export async function runWatchdog(env, nowMs = Date.now(), config = defaults) {
  const report = { at: utc(nowMs), leasesReleased: 0, silent: [], alerts: 0, pushes: 0, budgets: [], errors: [] };
  const step = async (name, fn) => {
    try { await fn(); } catch (e) { report.errors.push(`${name}: ${message(e)}`); }
  };

  await step('leases', () => releaseExpiredLeases(env, nowMs, report));
  await step('heartbeats', () => checkHeartbeats(env, nowMs, config, report));
  await step('budgets', () => checkBudgets(env, nowMs, config, report));
  await step('self', () => writeOwnHeartbeat(env, nowMs, report));
  return report;
}

async function releaseExpiredLeases(env, nowMs, report) {
  const now = utc(nowMs);
  const { results } = await env.DB
    .prepare(
      `UPDATE tasks SET status = 'open', worker = NULL, lease_until = NULL, updated_at = ?1
       WHERE status = 'in_progress' AND lease_until IS NOT NULL AND lease_until < ?1
       RETURNING id`,
    )
    .bind(now)
    .all();
  report.leasesReleased = (results || []).length;
}

async function checkHeartbeats(env, nowMs, config, report) {
  const { results } = await env.DB.prepare('SELECT worker, seen_at, muted FROM heartbeats').all();
  const rows = results || [];

  for (const [worker, limit] of Object.entries(config.heartbeatLimits)) {
    const row = rows.find((r) => r.worker === worker);
    const age = row ? ageMinutes(row.seen_at, nowMs) : Infinity;

    if (age < limit) {
      // Alive. If it was muted for maintenance, switch monitoring back on,
      // so a forgotten mute cannot disable the check forever.
      if (row && Number(row.muted) === 1) {
        await env.DB.prepare('UPDATE heartbeats SET muted = 0 WHERE worker = ?1').bind(worker).run();
      }
      // Close the loop for the human: say when a silent worker is back.
      const open = await env.DB
        .prepare("SELECT 1 AS x FROM inbox WHERE source = 'alert' AND ref LIKE ?1 LIMIT 1")
        .bind(`silent:${worker}:%`)
        .first();
      if (open) {
        await reportOnce(env.DB, {
          source: 'recovered', ref: `back:${worker}:${row.seen_at}`, title: `${worker} is back`,
        }, nowMs);
      }
      continue;
    }

    if (row && Number(row.muted) === 1) continue; // planned maintenance

    report.silent.push(worker);
    // The ref is tied to the last heartbeat, so one outage means one alert,
    // however long it lasts and however often the job runs.
    const since = row ? row.seen_at : 'never';
    const title = `${worker} is not responding`;
    const body = row
      ? `Last heartbeat ${since} UTC (${age} min ago). Running work waits; leases free up when they expire.`
      : 'No heartbeat has ever been recorded.';
    const isNew = await reportOnce(env.DB, { source: 'alert', ref: `silent:${worker}:${since}`, title, body, urgent: true }, nowMs);
    if (isNew) {
      report.alerts++;
      if (await push(env, title, body)) report.pushes++; // outages ignore quiet hours
    }
  }
}

/** Sum of costs for one service since the start of the local day or month. */
export async function spend(env, nowMs, config, { service, period }) {
  const local = localTime(nowMs, config.timeZone);
  const { results } = await env.DB.prepare('SELECT amount, created_at FROM costs WHERE service = ?1').bind(service).all();
  let total = 0;
  for (const row of results || []) {
    const t = localTime(Date.parse(row.created_at.replace(' ', 'T') + 'Z'), config.timeZone);
    if (period === 'day' ? t.date === local.date : t.month === local.month) total += Number(row.amount);
  }
  return { total, window: period === 'day' ? local.date : local.month };
}

async function checkBudgets(env, nowMs, config, report) {
  const quiet = isQuiet(nowMs, config.timeZone, config.quietHours);

  for (const budget of config.budgets) {
    const { total, window } = await spend(env, nowMs, config, budget);
    // 1e-9 only absorbs floating point residue from summing; exactly 80 % stays 80 %.
    const ratio = total / budget.cap + 1e-9;
    const level = ratio >= 1 ? 100 : ratio >= config.budgetWarnAt ? 80 : 0;
    if (!level) continue;

    const percent = Math.round((total / budget.cap) * 1000) / 10;
    const title = `Budget ${budget.name} at ${percent} % (${total.toFixed(2)} of ${budget.cap} ${budget.unit})`;
    const body = level === 100
      ? 'Cap reached. Enforcement is the hard limit at the provider. This is the notice.'
      : 'Warning threshold reached. Nothing is switched off.';
    // One entry per budget, window and level: a new day or month warns again.
    const isNew = await reportOnce(env.DB, { source: 'alert', ref: `budget:${budget.name}:${window}:${level}`, title, body, urgent: true }, nowMs);
    if (isNew) {
      report.budgets.push(`${budget.name}:${level}`);
      if (!quiet && await push(env, title, body, 'default')) report.pushes++;
    }
  }
}

async function writeOwnHeartbeat(env, nowMs, report) {
  const note = `leases released: ${report.leasesReleased} · silent: ${report.silent.join(', ') || 'none'}`
    + (report.errors.length ? ` · errors: ${report.errors.length}` : '');
  await env.DB
    .prepare(
      `INSERT INTO heartbeats (worker, seen_at, muted, note) VALUES ('watchdog', ?1, 0, ?2)
       ON CONFLICT (worker) DO UPDATE SET seen_at = excluded.seen_at, note = excluded.note`,
    )
    .bind(utc(nowMs), note)
    .run();
}
