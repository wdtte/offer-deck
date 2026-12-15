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

CREATE TABLE IF NOT EXISTS job_exchanges(
 job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 first_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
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

-- Archive non-sending outcomes separately from active job status.
CREATE TABLE IF NOT EXISTS delivery_outcomes(
 task INTEGER PRIMARY KEY REFERENCES delivery_queue(id) ON DELETE CASCADE,
 outcome TEXT NOT NULL CHECK(outcome IN ('failed','contacted'))
);
DROP TRIGGER IF EXISTS delivery_transition;
CREATE TRIGGER delivery_transition
BEFORE UPDATE OF state ON delivery_queue
WHEN NOT (
  (OLD.state = 'queued' AND NEW.state IN ('sending','cancelled')) OR
  (OLD.state = 'sending' AND NEW.state IN ('sent','review','skipped')) OR
  (OLD.state = 'review' AND NEW.state IN ('sent','cancelled','skipped')) OR
  (OLD.state IN ('sending','skipped') AND NEW.state='cancelled'
    AND EXISTS(SELECT 1 FROM delivery_outcomes WHERE task=OLD.id))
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
DROP VIEW IF EXISTS recruiter_activity;
CREATE VIEW recruiter_activity AS
 SELECT job_id,display_name,role,observed_at,activity AS observed_activity,
 CASE WHEN activity IS NULL OR observed_at IS NULL THEN '未知'
 WHEN date(observed_at,'unixepoch','localtime') != date('now','localtime')
   OR (activity IN ('在线','刚刚活跃') AND observed_at<=unixepoch()-900)
   OR (activity IN ('1小时内活跃','24小时内活跃') AND observed_at<=unixepoch()-3600) THEN '未知'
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
DROP VIEW IF EXISTS eligible_queue;
CREATE VIEW eligible_queue AS
 SELECT q.id,q.authorized_until FROM delivery_queue q JOIN jobs j ON j.id=q.job_id
 WHERE q.account_key='local' AND q.state='queued' AND j.recruiter_key=q.recruiter_key
 AND j.title=q.title AND j.company=q.company AND j.platform='boss'
 AND j.contacted IS NOT 1 AND j.resume_seen IS NULL AND NOT j.ignored
 AND NOT EXISTS(SELECT 1 FROM job_state WHERE job_id=j.id AND status!='new')
 AND NOT EXISTS(SELECT 1 FROM delivery_queue WHERE state='sending');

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

-- A single local account owns all sessions. Retain attempts after manual reconciliation.
CREATE TABLE IF NOT EXISTS delivery_days(
 day TEXT PRIMARY KEY, paused INTEGER NOT NULL DEFAULT 0, exhausted INTEGER NOT NULL DEFAULT 0,
 reason TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS plan_options(
 item INTEGER PRIMARY KEY REFERENCES apply_plan_items(id) ON DELETE CASCADE,
 attach INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS batch_tasks(
 task INTEGER PRIMARY KEY REFERENCES delivery_queue(id), day TEXT NOT NULL,
 use_default INTEGER NOT NULL, expires INTEGER NOT NULL, stages TEXT NOT NULL DEFAULT '',
 attempted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS batch_day ON batch_tasks(day,attempted);
CREATE TABLE IF NOT EXISTS greeting_usage(
 day TEXT PRIMARY KEY, used INTEGER NOT NULL CHECK(used BETWEEN 0 AND 150), observed_ms INTEGER NOT NULL
);
-- Only unconfirmed work after the snapshot needs a temporary reservation.
CREATE VIEW IF NOT EXISTS greeting_budget AS
 SELECT g.day,g.used,g.observed_ms,g.used+(
   SELECT count(DISTINCT q.job_id) FROM delivery_queue q JOIN batch_tasks b ON b.task=q.id
   WHERE b.day=g.day AND (q.state='sending' OR (q.state IN ('sent','review')
     AND (q.finished_at IS NULL OR unixepoch(q.finished_at)*1000+999>=g.observed_ms)))
 ) committed FROM greeting_usage g;
DROP VIEW IF EXISTS plan_budget;
CREATE VIEW plan_budget AS
 SELECT i.scheduled_date day,CASE WHEN g.day IS NULL THEN count(*) ELSE
   g.committed+count(DISTINCT i.job_id) FILTER(WHERE i.status='pending' AND
     NOT EXISTS(SELECT 1 FROM delivery_queue q WHERE q.job_id=i.job_id AND q.state IN ('sending','sent','review')))
   END total
 FROM apply_plan_items i LEFT JOIN greeting_budget g ON i.scheduled_date=g.day
 WHERE i.status!='removed' GROUP BY i.scheduled_date;
CREATE TRIGGER IF NOT EXISTS limit_plan_insert AFTER INSERT ON apply_plan_items
 WHEN NEW.status='pending' AND (SELECT total FROM plan_budget WHERE day=NEW.scheduled_date)>150
 BEGIN SELECT RAISE(ABORT,'当日跨会话预算超过 150，请调整日期'); END;
CREATE TRIGGER IF NOT EXISTS limit_plan_move AFTER UPDATE OF scheduled_date,status ON apply_plan_items
 WHEN NEW.status='pending' AND (SELECT total FROM plan_budget WHERE day=NEW.scheduled_date)>150
 BEGIN SELECT RAISE(ABORT,'当日跨会话预算超过 150，请调整日期'); END;
CREATE TRIGGER IF NOT EXISTS revoke_item AFTER UPDATE OF greeting,scheduled_date,priority,status ON apply_plan_items
 BEGIN UPDATE delivery_queue SET state='cancelled',authorized_until=0 WHERE state='queued' AND item_id=NEW.id; END;
CREATE TRIGGER IF NOT EXISTS revoke_job AFTER UPDATE OF title,company,recruiter_key,url,body,description,salary,location,experience ON jobs
 WHEN OLD.title IS NOT NEW.title OR OLD.company IS NOT NEW.company OR OLD.recruiter_key IS NOT NEW.recruiter_key
 OR OLD.url IS NOT NEW.url OR OLD.body IS NOT NEW.body OR OLD.description IS NOT NEW.description
 OR OLD.salary IS NOT NEW.salary OR OLD.location IS NOT NEW.location OR OLD.experience IS NOT NEW.experience
 BEGIN UPDATE delivery_queue SET state='cancelled',authorized_until=0 WHERE state='queued' AND job_id=NEW.id AND id IN (SELECT task FROM batch_tasks); END;
CREATE TRIGGER IF NOT EXISTS revoke_image AFTER UPDATE OF image,filename ON preferences
 WHEN OLD.image IS NOT NEW.image OR OLD.filename IS NOT NEW.filename
 BEGIN UPDATE delivery_queue SET state='cancelled',authorized_until=0 WHERE state='queued' AND image!='' AND id IN (SELECT task FROM batch_tasks); END;
-- Candidate edits must not rewrite an already reviewed plan.
DROP TRIGGER IF EXISTS revoke_draft;
CREATE TRIGGER revoke_draft AFTER UPDATE OF draft ON assistant_jobs
 WHEN NEW.kind='pool' AND NEW.draft IS NOT OLD.draft
 BEGIN
 UPDATE apply_plan_items SET greeting=coalesce(OLD.draft,(SELECT body FROM jobs WHERE id=NEW.job),'')
 WHERE job_id=NEW.job AND status='pending' AND greeting IS NULL
 AND plan_id IN (SELECT id FROM apply_plans WHERE session=NEW.session);
 END;
-- Retain only the most recent cancellation, never a delivery authorization.
CREATE TABLE IF NOT EXISTS plan_return_undo(
 slot INTEGER PRIMARY KEY CHECK(slot=1), token TEXT NOT NULL,
 before_json TEXT NOT NULL CHECK(json_valid(before_json)),
 after_json TEXT NOT NULL CHECK(json_valid(after_json))
);
CREATE TRIGGER IF NOT EXISTS forget_deleted_return AFTER DELETE ON apply_plan_items
 WHEN EXISTS(SELECT 1 FROM plan_return_undo u, json_each(u.before_json) e
             WHERE json_extract(e.value,'$.item')=OLD.id)
 BEGIN DELETE FROM plan_return_undo; END;
CREATE TABLE IF NOT EXISTS plan_skips(item INTEGER PRIMARY KEY REFERENCES apply_plan_items(id) ON DELETE CASCADE);

-- Release old pre-click failures without touching contact history or retrying.
INSERT OR IGNORE INTO delivery_outcomes(task,outcome)
 SELECT q.id,CASE WHEN q.result_detail='已经沟通' THEN 'contacted' ELSE 'failed' END
 FROM delivery_queue q JOIN batch_tasks b ON b.task=q.id
 WHERE q.state='skipped' AND (q.result_detail='已经沟通' OR
   (b.stages='会话 未执行 · 文字 未执行 · 附件 未执行' AND q.result_detail IN
    ('岗位或沟通入口无法校验','招聘者标识缺失或不匹配','无法确认沟通按钮状态',
     '岗位地址不匹配','岗位标题缺失或不匹配','存在多个可见沟通入口','未找到可见的立即沟通或继续沟通按钮',
     '沟通按钮不可用','页面招聘者标识冲突','招聘者标识与授权不匹配','未找到招聘者标识')));
UPDATE delivery_queue SET state='cancelled',authorized_until=0
 WHERE state='skipped' AND id IN (SELECT task FROM delivery_outcomes);
-- End outcome migration.

CREATE TABLE IF NOT EXISTS delivery_resets(
 task INTEGER PRIMARY KEY REFERENCES delivery_outcomes(task) ON DELETE CASCADE,
 reset_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE VIEW IF NOT EXISTS resettable_failures AS
 SELECT q.id task,q.job_id,q.item_id
 FROM delivery_queue q JOIN delivery_outcomes o ON o.task=q.id
 JOIN apply_plan_items i ON i.id=q.item_id AND i.job_id=q.job_id
 JOIN inbox j ON j.id=q.job_id
 WHERE o.outcome='failed' AND q.state='cancelled' AND i.status='removed'
 AND j.status IN ('new','draft') AND j.contacted IS NOT 1 AND j.first_seen IS NULL
 AND NOT EXISTS(SELECT 1 FROM job_exchanges WHERE job_id=j.id)
 AND NOT EXISTS(SELECT 1 FROM delivery_resets WHERE task=q.id)
 AND NOT EXISTS(SELECT 1 FROM delivery_queue later WHERE later.job_id=j.id AND later.id>q.id)
 AND NOT EXISTS(SELECT 1 FROM apply_plan_items other WHERE other.job_id=j.id AND other.status!='removed');
CREATE TRIGGER IF NOT EXISTS revoke_attachment AFTER UPDATE OF attach ON plan_options
 WHEN OLD.attach IS NOT NEW.attach
 BEGIN UPDATE delivery_queue SET state='cancelled',authorized_until=0 WHERE state='queued' AND item_id=NEW.item; END;

CREATE TABLE IF NOT EXISTS chat_sync_state(
 job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 unread INTEGER NOT NULL CHECK(unread IN (0,1))
);
CREATE TRIGGER IF NOT EXISTS clear_sync_on_reassignment AFTER UPDATE OF recruiter_key ON jobs
 WHEN NEW.recruiter_key IS NOT OLD.recruiter_key
 BEGIN DELETE FROM chat_sync_state WHERE job_id=NEW.id; END;

CREATE TABLE IF NOT EXISTS job_conversations(
 job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 initiator TEXT, last_side TEXT NOT NULL, last_ms INTEGER NOT NULL,
 mine_ms INTEGER NOT NULL, peer_ms INTEGER NOT NULL,
 seen INTEGER NOT NULL, replied INTEGER NOT NULL, intent_code TEXT,
 receipt_ms INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS clear_chat_on_reassignment AFTER UPDATE OF recruiter_key ON jobs
 WHEN NEW.recruiter_key IS NOT OLD.recruiter_key
 BEGIN DELETE FROM job_conversations WHERE job_id=NEW.id; END;
CREATE VIEW IF NOT EXISTS chat_summary AS
 SELECT *,CASE intent_code WHEN 'invite' THEN '可继续沟通' WHEN 'decline' THEN '疑似拒绝'
 WHEN 'unknown' THEN '意向不明' END intent,
 CASE WHEN last_side='me' THEN iif(seen,'已读待回复','我已发消息')
 WHEN intent_code='invite' THEN '可继续沟通' WHEN intent_code='decline' THEN '疑似拒绝'
 WHEN initiator='boss' AND NOT replied THEN '对方主动联系' ELSE '待我回复' END progress
 FROM job_conversations;

CREATE TABLE IF NOT EXISTS conversation_messages(
 id INTEGER PRIMARY KEY,
 job_id INTEGER NOT NULL REFERENCES job_conversations(job_id) ON DELETE CASCADE,
 message_key TEXT NOT NULL,
 sender TEXT NOT NULL CHECK(sender IN ('me','boss')),
 sent_ms INTEGER NOT NULL,
 body TEXT NOT NULL,
 UNIQUE(job_id,message_key)
);
CREATE INDEX IF NOT EXISTS conversation_order ON conversation_messages(job_id,sent_ms,id);

CREATE TABLE IF NOT EXISTS recruiter_avatars(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 recruiter_key TEXT NOT NULL UNIQUE,
 source TEXT NOT NULL,
 image BLOB
);

CREATE TABLE IF NOT EXISTS pending_threads(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 ref TEXT NOT NULL UNIQUE,
 meta TEXT NOT NULL CHECK(json_valid(meta))
);
CREATE TABLE IF NOT EXISTS pending_messages(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 thread_id INTEGER NOT NULL REFERENCES pending_threads(id) ON DELETE CASCADE,
 identity TEXT NOT NULL, message TEXT NOT NULL CHECK(json_valid(message)),
 UNIQUE(thread_id,identity)
);

-- Negative message ids refer to pending_messages, positive ids to conversation_messages.
CREATE TABLE IF NOT EXISTS chat_display_order(
 message_id INTEGER PRIMARY KEY, position INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS clear_pending_order AFTER DELETE ON pending_messages
 BEGIN DELETE FROM chat_display_order WHERE message_id=-OLD.id; END;
CREATE TRIGGER IF NOT EXISTS clear_bound_order AFTER DELETE ON conversation_messages
 BEGIN DELETE FROM chat_display_order WHERE message_id=OLD.id; END;

CREATE TABLE IF NOT EXISTS chat_list_times(
 job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 at_ms INTEGER NOT NULL, date_only INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS clear_chat_list_time AFTER UPDATE OF recruiter_key ON jobs
 WHEN NEW.recruiter_key IS NOT OLD.recruiter_key
 BEGIN DELETE FROM chat_list_times WHERE job_id=NEW.id; END;

CREATE TABLE IF NOT EXISTS chat_list_previews(
 job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 preview TEXT NOT NULL, unread INTEGER NOT NULL, at_ms INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS clear_chat_preview AFTER UPDATE OF recruiter_key ON jobs
 WHEN NEW.recruiter_key IS NOT OLD.recruiter_key
 BEGIN DELETE FROM chat_list_previews WHERE job_id=NEW.id; END;

CREATE TABLE IF NOT EXISTS chat_refs(
 ref TEXT PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE
);
CREATE TRIGGER IF NOT EXISTS clear_chat_refs AFTER UPDATE OF recruiter_key ON jobs
 WHEN NEW.recruiter_key IS NOT OLD.recruiter_key
 BEGIN DELETE FROM chat_refs WHERE job_id=NEW.id; END;

CREATE TABLE IF NOT EXISTS connector_events(
 id INTEGER PRIMARY KEY,
 source TEXT NOT NULL, object TEXT NOT NULL, reason TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('Normal','Warning')),
 message TEXT NOT NULL, first_ms INTEGER NOT NULL, last_ms INTEGER NOT NULL,
 occurrences INTEGER NOT NULL DEFAULT 1,
 UNIQUE(source,object,reason,kind)
);
CREATE INDEX IF NOT EXISTS connector_events_recent ON connector_events(last_ms DESC,id DESC);
CREATE TRIGGER IF NOT EXISTS limit_connector_events AFTER INSERT ON connector_events
 BEGIN DELETE FROM connector_events WHERE id IN
   (SELECT id FROM connector_events ORDER BY last_ms DESC,id DESC LIMIT -1 OFFSET 500); END;

CREATE TABLE IF NOT EXISTS deep_chat_checks(
 ref TEXT PRIMARY KEY, name TEXT NOT NULL, stamp TEXT NOT NULL,
 reason TEXT NOT NULL, ticket TEXT NOT NULL, messages INTEGER NOT NULL DEFAULT 0
);
