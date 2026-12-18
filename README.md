# agent-guardrails

Guardrails for AI agent teams on Cloudflare Workers: a watchdog, cost caps and a signed release gate. No framework, no dependencies, no running cost.

![test](https://github.com/bpatrick89/agent-guardrails/actions/workflows/test.yml/badge.svg)

## The problem

Once several AI agents work on real repositories around the clock, three things go wrong sooner or later:

1. **An agent dies quietly.** Its task stays "in progress" forever and nobody notices.
2. **Costs drift.** A loop calls a paid model all night.
3. **Something reaches production that no human looked at.**

This repository is a small, tested answer to each of them. It is extracted from a private multi-agent system that I run for my own projects.

## What it does

| Guardrail | Behaviour |
|---|---|
| **Lease recovery** | Tasks are claimed with a time-limited lease. Expired leases are released, so stuck work becomes available again. |
| **Heartbeat watch** | Every long-running worker reports a heartbeat. Silence beyond its limit raises one alert per outage, and one notice when it is back. |
| **Cost caps** | Spend per service is compared against daily or monthly caps: a warning at 80 %, an alert at 100 %, each once per period. |
| **Quiet hours** | Cost warnings do not push at night. A real outage still does. |
| **Release gate** | A push to the production branch is only accepted if a human approved that exact commit. Approvals are HMAC-signed, so a row written straight into the database approves nothing. |
| **Webhook hardening** | GitHub signatures are verified on the raw body, repositories come from a fixed allow-list, forks are ignored. |

## Design decisions

- **The watchdog uses no model.** The component that watches the AI must not depend on the AI. It is plain SQL on a cron trigger.
- **Report, do not act.** The guardrails raise alerts and leave decisions such as rollbacks to a human. An automated guard that can also change production is a second thing to guard.
- **Idempotent by construction.** Every alert is written with a unique `(source, ref)` key. The job can run every minute and a webhook can be redelivered ten times: each incident still appears once.
- **Steps fail independently.** If the cost check breaks, heartbeats are still checked and the failure is listed in the report.
- **The watchdog is watched.** It writes its own heartbeat, so workers can detect a dead watchdog.
- **Fail closed.** No webhook secret means no webhook. No approval secret means no approval is valid.

## How the release gate works

```mermaid
sequenceDiagram
    participant A as Agent
    participant G as GitHub
    participant H as Human
    participant W as Worker (release gate)
    participant D as D1

    A->>G: opens pull request on its own branch
    H->>W: approves commit abc123
    W->>D: stores approval + HMAC(repo, sha, approver, time)
    G->>W: webhook: push to production (signed)
    W->>W: verify GitHub signature on raw body
    W->>D: look up approval for this commit
    W->>W: recompute HMAC and compare in constant time
    alt approved and signature valid
        W-->>G: allowed
    else anything else
        W->>D: one alert in the inbox
        W-->>H: push notification
    end
```

## Project layout

```
src/
  watchdog.js       leases, heartbeats, budgets, own heartbeat
  release-gate.js   signed approvals and the production push check
  webhook.js        GitHub webhook: signature, allow-list, routing
  inbox.js          report-once helper and optional push
  time.js           UTC storage, local time via Intl (DST-safe)
  config.js         limits, budgets, quiet hours, guarded repositories
  index.js          Worker entry: fetch + scheduled
schema.sql          five tables
test/               26 tests against real SQL on an in-memory SQLite
```

## Run the tests

Requires Node.js 22.13 or newer. There is nothing to install.

```bash
git clone https://github.com/bpatrick89/agent-guardrails
cd agent-guardrails
npm test
```

The tests run the real SQL against `node:sqlite` through a small D1 stand-in (`test/helpers/d1.mjs`), so they need no network and no Cloudflare account.

## Deploy

```bash
npx wrangler d1 create agent-guardrails        # copy the id into wrangler.jsonc
npx wrangler d1 execute agent-guardrails --remote --file schema.sql
npx wrangler secret put APPROVAL_SECRET
npx wrangler secret put WEBHOOK_SECRET
npx wrangler deploy
```

Then add a webhook in your GitHub repository that sends `push` events to `https://<your-worker>/webhook/github` with the same secret, and list the repository in `src/config.js`.

## What is not in here

This is the guardrail layer only. The agents themselves, their prompts, the task router and the user interface of the original system are not part of this repository.

## License

MIT
