-- v1. Enable foreign_keys and busy_timeout on every connection.
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS assistant_sessions(
 id TEXT PRIMARY KEY NOT NULL,
 title TEXT NOT NULL,
 history TEXT NOT NULL CHECK(json_valid(history)),
 updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS model_keys(
 base TEXT PRIMARY KEY NOT NULL,
 api_key TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_tags(
 job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
 tag TEXT NOT NULL COLLATE NOCASE,
 PRIMARY KEY(job_id,tag)
);

CREATE TABLE IF NOT EXISTS browser_activity(
 job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 first_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 resume_seen TEXT
);

CREATE TABLE IF NOT EXISTS detail_requests(
 job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 ticket TEXT NOT NULL UNIQUE, result TEXT
);

CREATE TABLE IF NOT EXISTS company_logos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,
  image BLOB
);

CREATE TABLE IF NOT EXISTS assistant_jobs(
 session TEXT NOT NULL REFERENCES assistant_sessions(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('pool','results')),
 job INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
 draft TEXT,
 PRIMARY KEY(session,kind,job)
);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  platform TEXT NOT NULL DEFAULT 'boss',
  job_key TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  salary TEXT,
  location TEXT,
  experience TEXT,
  description TEXT,
  recruiter_key TEXT,
  collected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(platform, job_key)
);

-- One editable greeting per account and job.
CREATE TABLE IF NOT EXISTS drafts (
  account_key TEXT NOT NULL,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  body TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(account_key, job_id)
);

-- Only explicit confirmation creates a delivery. Never send from drafts.
CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_key TEXT NOT NULL,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  recruiter_key TEXT NOT NULL CHECK(length(trim(recruiter_key)) > 0),
  confirmed_body TEXT NOT NULL CHECK(length(trim(confirmed_body)) > 0),
  confirmed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN
    ('queued','sending','sent','review','cancelled','skipped')),
  claimed_at TEXT,
  finished_at TEXT,
  result_detail TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS one_delivery_per_job
ON deliveries(account_key, job_id) WHERE state <> 'cancelled';

CREATE TRIGGER IF NOT EXISTS freeze_delivery
BEFORE UPDATE OF account_key, job_id, recruiter_key, confirmed_body, confirmed_at ON deliveries
BEGIN
  SELECT RAISE(ABORT, 'Cancel and confirm a new delivery to change the message or recipient');
END;

CREATE TRIGGER IF NOT EXISTS delivery_transition
BEFORE UPDATE OF state ON deliveries
WHEN NOT (
  (OLD.state = 'queued' AND NEW.state IN ('sending','cancelled')) OR
  (OLD.state = 'sending' AND NEW.state IN ('sent','review','skipped')) OR
  (OLD.state = 'review' AND NEW.state IN ('sent','cancelled','skipped'))
)
BEGIN
  SELECT RAISE(ABORT, 'Invalid delivery state transition');
END;

CREATE TABLE IF NOT EXISTS ignored(job_id INTEGER PRIMARY KEY REFERENCES jobs(id));
CREATE VIEW IF NOT EXISTS inbox AS
SELECT j.*,coalesce(d.body,'') body,t.confirmed_body,t.result_detail,t.id task,
coalesce(t.state,case when i.job_id is not null then 'ignored' when length(trim(d.body))>0 then 'draft' else 'new' end) status
FROM jobs j LEFT JOIN drafts d ON j.id=d.job_id AND d.account_key='local'
LEFT JOIN deliveries t ON j.id=t.job_id AND t.account_key='local' AND t.state!='cancelled'
LEFT JOIN ignored i ON i.job_id=j.id;

CREATE TABLE IF NOT EXISTS job_extra(
 job_id INTEGER PRIMARY KEY REFERENCES jobs(id),
 contacted INTEGER,
 analysis TEXT,
 checked INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS preferences(
 id INTEGER PRIMARY KEY CHECK(id=1), base TEXT NOT NULL, model TEXT NOT NULL,
 resume TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '', filename TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO preferences(id,base,model) VALUES(1,'https://api.openai.com/v1','gpt-4.1-mini');
CREATE TABLE IF NOT EXISTS dispatch(
 task INTEGER PRIMARY KEY REFERENCES deliveries(id),
 company TEXT NOT NULL,title TEXT NOT NULL,
 image TEXT NOT NULL, filename TEXT NOT NULL,
 authorized_until INTEGER NOT NULL DEFAULT 0
);
