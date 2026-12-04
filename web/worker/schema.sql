-- The waitlists. Apply with: npx wrangler d1 execute intheloop-waitlist --remote --file worker/schema.sql
-- Every statement is IF NOT EXISTS, so applying it again changes nothing, and nothing here alters or
-- drops a table that holds sign-ups (ADR-116).

-- People who asked for one email when In the Loop runs on their computer (ADR-114).
CREATE TABLE IF NOT EXISTS waitlist (
  email TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- People who asked to hear about one thing that isn't out yet: 'iphone' (In the Loop for iPhone) or
-- 'mac' (the Mac download, before launch day). One row per email and thing asked for (ADR-116).
CREATE TABLE IF NOT EXISTS signups (
  email TEXT NOT NULL,
  wants TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (email, wants)
);

-- Everyone on any list, one row per email and list: `select * from everyone order by created_at`.
CREATE VIEW IF NOT EXISTS everyone AS
  SELECT email, 'computer' AS wants, platform AS detail, created_at FROM waitlist
  UNION ALL
  SELECT email, wants, NULL AS detail, created_at FROM signups;
