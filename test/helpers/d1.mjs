// A small stand-in for Cloudflare D1 on top of node:sqlite, so the real
// SQL runs in tests without any network or account.

import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export function createDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../../schema.sql', import.meta.url), 'utf8'));

  const statement = (sql, params = []) => ({
    bind: (...next) => statement(sql, next),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
    run: async () => { sqlite.prepare(sql).run(...params); return { success: true }; },
  });

  return {
    prepare: (sql) => statement(sql),
    /** Direct access for arranging and asserting in tests. */
    raw: sqlite,
  };
}

export const at = (iso) => Date.parse(iso);
