// GitHub webhook receiver.
//
// Verifies the X-Hub-Signature-256 header before reading the event, accepts
// only repositories from a fixed allow-list, and hands pushes to the
// production branch over to the release gate.

import { config as defaults } from './config.js';
import { hmacHex, safeEqual, checkProductionPush } from './release-gate.js';

const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

/** Returns the allow-listed spelling of a repository name, or null. Forks have another owner and do not match. */
export function knownRepo(fullName, config = defaults) {
  const wanted = String(fullName || '').toLowerCase();
  return config.guardedRepos.find((r) => r.toLowerCase() === wanted) || null;
}

export async function handleWebhook(request, env, config = defaults) {
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!env.WEBHOOK_SECRET) return json(503, { error: 'webhook_secret_missing' });

  // Sign the raw bytes exactly as received. Parsing first and re-serialising
  // would change the body and break the signature.
  const raw = await request.text();
  const expected = 'sha256=' + (await hmacHex(env.WEBHOOK_SECRET, raw));
  if (!safeEqual(expected, request.headers.get('x-hub-signature-256') || '')) return json(401, { error: 'bad_signature' });

  let event;
  try { event = JSON.parse(raw); } catch { return json(400, { error: 'bad_json' }); }

  if (request.headers.get('x-github-event') !== 'push') return json(200, { ignored: 'event' });
  const repo = knownRepo(event.repository && event.repository.full_name, config);
  if (!repo || (event.repository && event.repository.fork)) return json(200, { ignored: 'repository' });
  if (event.ref !== config.productionRef) return json(200, { ignored: 'branch' });

  const result = await checkProductionPush(env, {
    repo,
    sha: String(event.after || '').toLowerCase(),
    deleted: Boolean(event.deleted),
    forced: Boolean(event.forced),
  });
  return json(200, { repo, ...result });
}
