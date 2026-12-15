-- v2. Enable foreign_keys and busy_timeout on every connection.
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
  body TEXT NOT NULL DEFAULT '',
  draft_updated_at TEXT,
  ignored INTEGER NOT NULL DEFAULT 0 CHECK(ignored IN (0,1)),
  contacted INTEGER,
  first_seen TEXT,
  resume_seen TEXT,
  analysis TEXT,
  checked INTEGER NOT NULL DEFAULT 0,
  UNIQUE(platform, job_key)
);

-- Freeze the complete job and message snapshot together.
CREATE TABLE IF NOT EXISTS delivery_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_key TEXT NOT NULL DEFAULT 'local',
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  item_id INTEGER REFERENCES apply_plan_items(id) ON DELETE SET NULL,
  company TEXT NOT NULL, title TEXT NOT NULL,
  image TEXT NOT NULL DEFAULT '', filename TEXT NOT NULL DEFAULT '',
  authorized_until INTEGER NOT NULL DEFAULT 0,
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
ON delivery_queue(account_key, job_id) WHERE state <> 'cancelled';

CREATE TRIGGER IF NOT EXISTS freeze_delivery
BEFORE UPDATE OF account_key, job_id, recruiter_key, confirmed_body, confirmed_at, company, title, image, filename ON delivery_queue
BEGIN
  SELECT RAISE(ABORT, 'Cancel and confirm a new delivery to change the message or recipient');
END;

CREATE TRIGGER IF NOT EXISTS delivery_transition
BEFORE UPDATE OF state ON delivery_queue
WHEN NOT (
  (OLD.state = 'queued' AND NEW.state IN ('sending','cancelled')) OR
  (OLD.state = 'sending' AND NEW.state IN ('sent','review','skipped')) OR
  (OLD.state = 'review' AND NEW.state IN ('sent','cancelled','skipped'))
)
BEGIN
  SELECT RAISE(ABORT, 'Invalid delivery state transition');
END;

CREATE TABLE IF NOT EXISTS recruiter_profiles(
 job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 display_name TEXT, role TEXT, activity TEXT, observed_at INTEGER
);
CREATE TRIGGER IF NOT EXISTS recruiter_changed AFTER UPDATE OF recruiter_key ON jobs
 WHEN OLD.recruiter_key IS NOT NULL AND OLD.recruiter_key IS NOT NEW.recruiter_key
 BEGIN DELETE FROM recruiter_profiles WHERE job_id=NEW.id; END;
CREATE VIEW IF NOT EXISTS recruiter_activity AS
 SELECT job_id,display_name,role,observed_at,
 CASE WHEN activity IS NULL THEN '未知'
 WHEN date(observed_at,'unixepoch','localtime') != date('now','localtime')
   OR (activity IN ('在线','刚刚活跃') AND observed_at<=unixepoch()-900)
   OR (activity IN ('1小时内活跃','24小时内活跃') AND observed_at<=unixepoch()-3600) THEN '已过期'
 ELSE activity END activity_label
 FROM recruiter_profiles;

CREATE VIEW IF NOT EXISTS inbox AS
SELECT j.*,t.confirmed_body,t.result_detail,t.id task,t.filename,t.authorized_until,t.finished_at,
 CASE WHEN t.state IN ('sending','review','sent') THEN t.state
      WHEN j.resume_seen IS NOT NULL THEN 'sent'
      WHEN t.state IS NOT NULL THEN t.state
      WHEN j.ignored THEN 'ignored'
      WHEN j.contacted THEN 'contacted'
      WHEN s.status!='new' THEN s.status
      WHEN length(trim(j.body))>0 THEN 'draft' ELSE 'new' END status
FROM jobs j LEFT JOIN job_state s ON s.job_id=j.id
LEFT JOIN delivery_queue t ON j.id=t.job_id AND t.account_key='local' AND t.state!='cancelled';

-- Both authorization and claim recheck the recipient against current collection data.
CREATE VIEW IF NOT EXISTS eligible_queue AS
 SELECT q.id,q.authorized_until FROM delivery_queue q JOIN jobs j ON j.id=q.job_id
 WHERE q.account_key='local' AND q.state='queued' AND j.recruiter_key=q.recruiter_key
 AND j.title=q.title AND j.company=q.company AND j.platform='boss'
 AND j.contacted IS NOT 1 AND j.resume_seen IS NULL AND NOT j.ignored
 AND NOT EXISTS(SELECT 1 FROM job_state WHERE job_id=j.id AND status!='new')
 AND NOT EXISTS(SELECT 1 FROM delivery_queue WHERE state IN ('sending','review'));

CREATE TABLE IF NOT EXISTS extension_log(
 id INTEGER PRIMARY KEY, time INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
 level TEXT NOT NULL CHECK(level IN ('info','success','warning','error')),
 task TEXT NOT NULL, detail TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS trim_extension_log AFTER INSERT ON extension_log BEGIN
 DELETE FROM extension_log WHERE id<=NEW.id-100;
END;
CREATE TABLE IF NOT EXISTS preferences(
 id INTEGER PRIMARY KEY CHECK(id=1), base TEXT NOT NULL, model TEXT NOT NULL,
 resume TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '', filename TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO preferences(id,base,model) VALUES(1,'https://api.openai.com/v1','gpt-4.1-mini');
CREATE TABLE IF NOT EXISTS assistant_receipts(
 session TEXT NOT NULL REFERENCES assistant_sessions(id) ON DELETE CASCADE,
 request TEXT NOT NULL,
 result TEXT NOT NULL CHECK(json_valid(result)),
 PRIMARY KEY(session,request)
);

-- Manual follow-up only.
CREATE TABLE IF NOT EXISTS job_state(
 job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','applied','replied','rejected')),
 reason TEXT NOT NULL DEFAULT '',
 note TEXT NOT NULL DEFAULT '',
 tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags)),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS job_enrichment(
 job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 salary_source TEXT, salary_min REAL, salary_max REAL, months INTEGER,
 tech_tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tech_tags)),
 seniority TEXT, summary TEXT
);
CREATE TRIGGER IF NOT EXISTS invalidate_job_enrichment AFTER UPDATE OF description ON jobs
WHEN OLD.description IS NOT NEW.description
BEGIN
 UPDATE job_enrichment SET tech_tags='[]',seniority=NULL,summary=NULL WHERE job_id=NEW.id;
END;
CREATE TABLE IF NOT EXISTS result_sets(
 id TEXT PRIMARY KEY NOT NULL,
 session TEXT NOT NULL REFERENCES assistant_sessions(id) ON DELETE CASCADE,
 ids TEXT NOT NULL CHECK(json_valid(ids)),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS result_owner ON result_sets(session);
CREATE TABLE IF NOT EXISTS apply_plans(
 id TEXT PRIMARY KEY NOT NULL,
 session TEXT NOT NULL REFERENCES assistant_sessions(id) ON DELETE CASCADE,
 starts TEXT NOT NULL, ends TEXT NOT NULL, daily INTEGER NOT NULL CHECK(daily>0),
 weekly INTEGER NOT NULL CHECK(weekly>0), rule TEXT NOT NULL, reason TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS apply_plan_items(
 id INTEGER PRIMARY KEY,
 plan_id TEXT NOT NULL REFERENCES apply_plans(id) ON DELETE CASCADE,
 job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
 scheduled_date TEXT NOT NULL, priority INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','done','removed')),
 greeting TEXT,
 UNIQUE(plan_id,job_id)
);
CREATE INDEX IF NOT EXISTS planned_job ON apply_plan_items(job_id,status);
CREATE TRIGGER IF NOT EXISTS cancel_removed_plan BEFORE DELETE ON apply_plan_items BEGIN
 UPDATE delivery_queue SET state='cancelled',authorized_until=0 WHERE item_id=OLD.id AND state='queued';
END;
CREATE TRIGGER IF NOT EXISTS finish_plan AFTER UPDATE OF state ON delivery_queue
WHEN NEW.state IN ('sent','skipped') BEGIN
 UPDATE apply_plan_items SET status=CASE NEW.state WHEN 'sent' THEN 'done' ELSE 'removed' END
 WHERE job_id=NEW.job_id AND status='pending';
END;
CREATE TABLE IF NOT EXISTS operation_log(
 id INTEGER PRIMARY KEY,
 session TEXT NOT NULL REFERENCES assistant_sessions(id) ON DELETE CASCADE,
 request TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL,
 before_json TEXT NOT NULL, after_json TEXT NOT NULL,
 receipt TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 undone INTEGER NOT NULL DEFAULT 0, UNIQUE(session,request)
);
CREATE TABLE IF NOT EXISTS classification_rules(
 name TEXT PRIMARY KEY NOT NULL COLLATE NOCASE,
 positive TEXT NOT NULL CHECK(json_valid(positive)),
 negative TEXT NOT NULL CHECK(json_valid(negative))
);

-- Each row stores pre-segmented terms. Rust drains the dirty IDs before committing writes.
CREATE VIRTUAL TABLE IF NOT EXISTS jobs_fts USING fts5(title,tags,company,description,tokenize='unicode61');
CREATE TABLE IF NOT EXISTS jobs_fts_dirty(job_id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS jobs_fts_version(id INTEGER PRIMARY KEY CHECK(id=1), version TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS jobs_fts_insert AFTER INSERT ON jobs BEGIN
 INSERT INTO jobs_fts_dirty VALUES(NEW.id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jobs_fts_update AFTER UPDATE OF title,company,description ON jobs
WHEN OLD.title IS NOT NEW.title OR OLD.company IS NOT NEW.company OR OLD.description IS NOT NEW.description BEGIN
 INSERT INTO jobs_fts_dirty VALUES(NEW.id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jobs_fts_delete AFTER DELETE ON jobs BEGIN
 DELETE FROM jobs_fts WHERE rowid=OLD.id;
 DELETE FROM jobs_fts_dirty WHERE job_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS jobs_fts_tag_insert AFTER INSERT ON job_tags BEGIN
 INSERT INTO jobs_fts_dirty VALUES(NEW.job_id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jobs_fts_tag_update AFTER UPDATE ON job_tags BEGIN
 INSERT INTO jobs_fts_dirty VALUES(OLD.job_id),(NEW.job_id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jobs_fts_tag_delete AFTER DELETE ON job_tags BEGIN
 INSERT INTO jobs_fts_dirty VALUES(OLD.job_id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jobs_fts_tags_insert AFTER INSERT ON job_state WHEN NEW.tags!='[]' BEGIN
 INSERT INTO jobs_fts_dirty VALUES(NEW.job_id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jobs_fts_tags_update AFTER UPDATE OF tags ON job_state WHEN OLD.tags IS NOT NEW.tags BEGIN
 INSERT INTO jobs_fts_dirty VALUES(NEW.job_id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jobs_fts_tags_delete AFTER DELETE ON job_state WHEN OLD.tags!='[]' BEGIN
 INSERT INTO jobs_fts_dirty VALUES(OLD.job_id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jobs_fts_tech_tags_insert AFTER INSERT ON job_enrichment WHEN NEW.tech_tags!='[]' BEGIN
 INSERT INTO jobs_fts_dirty VALUES(NEW.job_id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jobs_fts_tech_tags_update AFTER UPDATE OF tech_tags ON job_enrichment WHEN OLD.tech_tags IS NOT NEW.tech_tags BEGIN
 INSERT INTO jobs_fts_dirty VALUES(NEW.job_id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jobs_fts_tech_tags_delete AFTER DELETE ON job_enrichment WHEN OLD.tech_tags!='[]' BEGIN
 INSERT INTO jobs_fts_dirty VALUES(OLD.job_id) ON CONFLICT DO NOTHING;
END;
CREATE TABLE IF NOT EXISTS classification_config(
 id INTEGER PRIMARY KEY CHECK(id=1),
 document TEXT NOT NULL CHECK(json_valid(document))
);

-- One row per run, model step, tool invocation or confirmation. Times are Unix milliseconds.
CREATE TABLE IF NOT EXISTS agent_trace(
 id INTEGER PRIMARY KEY,
 session TEXT NOT NULL REFERENCES assistant_sessions(id) ON DELETE CASCADE,
 run_id TEXT NOT NULL,
 turn INTEGER NOT NULL,
 step INTEGER,
 kind TEXT NOT NULL CHECK(kind IN ('run','model','tool','confirmation')),
 name TEXT NOT NULL,
 call_id TEXT,
 status TEXT NOT NULL CHECK(status IN ('running','ok','error','cancelled','interrupted','partial')),
 input TEXT CHECK(input IS NULL OR json_valid(input)),
 output TEXT CHECK(output IS NULL OR json_valid(output)),
 error TEXT,
 cached INTEGER NOT NULL DEFAULT 0,
 started_at INTEGER,
 finished_at INTEGER,
 duration_ms INTEGER
);
CREATE INDEX IF NOT EXISTS agent_trace_session ON agent_trace(session,turn,id);
CREATE INDEX IF NOT EXISTS agent_trace_run ON agent_trace(run_id,step,id);
