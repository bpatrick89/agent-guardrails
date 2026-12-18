// All tunables in one place.

export const config = {
  timeZone: 'Europe/Vienna',

  // Worker name -> minutes of silence before an alert is raised.
  // Keep this well above the worker's own heartbeat interval.
  heartbeatLimits: { 'build-server': 15 },

  // Cost caps. period: 'day' | 'month'.
  budgets: [
    { name: 'search-model', service: 'search-model', period: 'month', cap: 10, unit: 'EUR' },
    { name: 'fallback-api-daily', service: 'fallback-api', period: 'day', cap: 2, unit: 'USD' },
  ],
  budgetWarnAt: 0.8,

  // No push notifications for cost warnings at night. Outages still wake you.
  quietHours: { from: 22, until: 7 },

  // Repositories whose production branch is guarded by the release gate.
  guardedRepos: ['example/agent-hub', 'example/web-app'],
  productionRef: 'refs/heads/live',
};
