// Cloudflare Worker entry point.

import { runWatchdog } from './watchdog.js';
import { handleWebhook } from './webhook.js';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/webhook/github') return handleWebhook(request, env);
    if (pathname === '/health') return new Response('ok');
    return new Response('not found', { status: 404 });
  },

  // Cron trigger, see wrangler.jsonc.
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runWatchdog(env));
  },
};
