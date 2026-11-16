-- The waitlist: people who asked for one email when In the Loop runs on their computer.
-- Apply with: npx wrangler d1 execute intheloop-waitlist --remote --file worker/schema.sql
CREATE TABLE IF NOT EXISTS waitlist (
  email TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  created_at TEXT NOT NULL
);
