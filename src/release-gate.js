// Release gate: nothing reaches production without a signed human approval.
//
// An agent may open pull requests, but only a human approves a commit for
// the production branch. The approval is stored with an HMAC signature over
// (repo, sha, approver, time). When GitHub reports a push to production, the
// gate recomputes that signature. A row written straight into the database
// therefore approves nothing, because it cannot carry a valid signature.
//
// The gate reports. It does not roll back: that stays a deliberate action.

import { utc } from './time.js';
import { reportOnce, push } from './inbox.js';

const encoder = new TextEncoder();
const toHex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(text)));
}

/** Constant-time comparison, so timing does not leak how many characters matched. */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const payload = (a) => `release|${a.repo}|${a.sha}|${a.approved_by}|${a.approved_at}`;

/** Record a human approval for one commit. Called from an authenticated UI action. */
export async function approve(env, { repo, sha, approvedBy }, nowMs = Date.now()) {
  if (!env.APPROVAL_SECRET) throw new Error('APPROVAL_SECRET is not configured');
  if (!/^[0-9a-f]{40}$/.test(String(sha))) throw new Error('sha must be a full 40-character commit id');
  const row = { repo, sha, approved_by: approvedBy, approved_at: utc(nowMs) };
  const signature = await hmacHex(env.APPROVAL_SECRET, payload(row));
  await env.DB
    .prepare('INSERT INTO approvals (repo, sha, approved_by, approved_at, signature) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(row.repo, row.sha, row.approved_by, row.approved_at, signature)
    .run();
  return { ...row, signature };
}

async function isGenuine(env, row) {
  if (!env.APPROVAL_SECRET || !/^[0-9a-f]{64}$/.test(String(row.signature || ''))) return false;
  return safeEqual(await hmacHex(env.APPROVAL_SECRET, payload(row)), row.signature);
}

/**
 * Check one push to the production branch.
 * Returns { allowed: true } or { allowed: false, alerted, reason }.
 * `alerted` is false when this exact incident was already reported.
 */
export async function checkProductionPush(env, { repo, sha, deleted = false, forced = false }, nowMs = Date.now()) {
  let reason;
  if (deleted) {
    reason = 'the production branch was deleted';
  } else if (!/^[0-9a-f]{40}$/.test(String(sha || ''))) {
    reason = 'the event carries no commit id';
  } else {
    const row = await env.DB
      .prepare('SELECT repo, sha, approved_by, approved_at, signature FROM approvals WHERE lower(repo) = lower(?1) AND sha = ?2')
      .bind(String(repo || ''), sha)
      .first();
    if (row && (await isGenuine(env, row))) return { allowed: true };
    reason = row
      ? `the approval for ${sha.slice(0, 12)} has no valid signature`
      : `commit ${sha.slice(0, 12)} was never approved${forced ? ' (forced push)' : ''}`;
  }

  const title = `Unapproved production change: ${String(repo || '?').slice(0, 80)}`;
  const body = `${reason}. Check the branch and return to the last approved commit.`;
  const ref = `release:${String(repo || '').toLowerCase()}:${deleted ? `deleted:${utc(nowMs)}` : sha}`;
  const alerted = await reportOnce(env.DB, { source: 'alert', ref, title, body, urgent: true }, nowMs);
  if (alerted) await push(env, title, body);
  return { allowed: false, alerted, reason };
}
