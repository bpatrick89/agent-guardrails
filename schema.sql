-- agent-guardrails: minimal D1 / SQLite schema

-- Work items that agents claim with a time-limited lease.
CREATE TABLE IF NOT EXISTS tasks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  title         TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'open',      -- open | in_progress | done
  worker        TEXT,                              -- who holds the lease
  lease_until   TEXT,                              -- UTC 'YYYY-MM-DD HH:MM:SS'
  updated_at    TEXT NOT NULL
);

-- One row per long-running worker. Workers upsert their own row.
CREATE TABLE IF NOT EXISTS heartbeats (
  worker        TEXT PRIMARY KEY,
  seen_at       TEXT NOT NULL,
  muted         INTEGER NOT NULL DEFAULT 0,        -- 1 = planned maintenance, no alert
  note          TEXT NOT NULL DEFAULT ''
);

-- Everything a human should see. (source, ref) is unique, so every
-- incident is reported exactly once no matter how often the job runs.
CREATE TABLE IF NOT EXISTS inbox (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  source        TEXT NOT NULL,                     -- alert | recovered | report
  ref           TEXT NOT NULL,
  title         TEXT NOT NULL,
  body          TEXT NOT NULL DEFAULT '',
  urgent        INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  UNIQUE (source, ref)
);

-- Cost records reported by workers after each model call.
CREATE TABLE IF NOT EXISTS costs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  service       TEXT NOT NULL,
  amount        REAL NOT NULL,
  created_at    TEXT NOT NULL
);

-- Human approvals for production releases. A row only counts if its
-- signature verifies, so writing to the table directly approves nothing.
CREATE TABLE IF NOT EXISTS approvals (
  repo          TEXT NOT NULL,
  sha           TEXT NOT NULL,
  approved_by   TEXT NOT NULL,
  approved_at   TEXT NOT NULL,
  signature     TEXT NOT NULL,
  PRIMARY KEY (repo, sha)
);
