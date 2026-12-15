mod agent;
mod storage;
mod plans;
mod connector;
mod batch;
mod recruiter;
mod conversations;
mod settings;
mod lookup;
mod inbox;
mod logos;
use std::sync::{Condvar, Mutex};
static DETAIL_WAKE: (Mutex<bool>, Condvar) = (Mutex::new(false), Condvar::new());
static GREETING_PROMPT: Mutex<Option<String>> = Mutex::new(None);
static RELOAD_PENDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
use rusqlite::{params, Connection};
use serde_json::{json, Value as V};
use std::{
    fs,
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
    time::Duration,
};
use tauri::Manager;
type ResultV = Result<V, Box<dyn std::error::Error>>;
struct App {
    path: PathBuf,
    key: String,
}
#[derive(Default)]
struct Discovery {
    startup: Startup,
    startup_retry: Option<std::time::Instant>,
    startup_id: String,
    retried_missing: bool,
    until: Option<std::time::Instant>,
    last: Option<std::time::Instant>,
}
#[derive(Default, PartialEq)]
enum Startup {
    #[default]
    Contacts,
    Messages,
    Running,
    Done,
}

impl Discovery {
    fn finish_startup(&mut self, result: Option<&V>) {
        // A short virtual list can hide older known threads. Retry once after cooling down.
        let missing = result.is_some_and(|v| v["absent"].as_u64().unwrap_or_default()>0);
        let retry = result.is_none() || (missing && !self.retried_missing);
        self.retried_missing |= missing;
        self.startup = if retry { Startup::Messages } else { Startup::Done };
        self.startup_retry = retry.then(|| std::time::Instant::now() + Duration::from_secs(900));
    }

    fn bootstrap(&mut self, app: &App, p: &V) -> Result<Option<V>, Box<dyn std::error::Error>> {
        if self.startup == Startup::Done || p["bootstrap"] != true {
            return Ok(None);
        }
        if self.startup == Startup::Running {
            return Ok(Some(json!({"startupDeferred":true,"active":self.update(None,false)})));
        }
        if self.startup_id.is_empty() {
            self.startup_id = uuid::Uuid::new_v4().to_string();
        }
        if self.startup == Startup::Contacts && p["contactsReady"] == self.startup_id {
            self.startup = Startup::Messages;
            self.startup_retry = None;
        }
        if self.startup_retry.is_some_and(|time| time > std::time::Instant::now()) || p["paused"] == true {
            return Ok(Some(json!({"startupDeferred":true,"active":self.update(None,false)})));
        }
        if self.startup == Startup::Contacts {
            // Lease prevents a disconnected worker from immediately replaying a full crawl.
            self.startup_retry = Some(std::time::Instant::now() + Duration::from_secs(900));
            return Ok(Some(json!({"startupContacts":self.startup_id})));
        }
        let task = conversations::startup(app)?;
        self.startup = Startup::Running;
        Ok(Some(task))
    }

    fn control(&mut self, enabled: Option<bool>) -> V {
        if enabled == Some(true) && self.update(None,false) == true { return json!(true); }
        if enabled.is_some() {
            *DETAIL_WAKE.0.lock().unwrap() = true;
            DETAIL_WAKE.1.notify_one();
        }
        self.update(enabled,false)
    }

    fn update(&mut self, enabled: Option<bool>, scan: bool) -> V {
        let now = std::time::Instant::now();
        if let Some(start) = enabled {
            self.until = start.then(|| now + Duration::from_secs(600));
        }
        let active = self.until.is_some_and(|end| end > now);
        if scan {
            let allow = active && self.last.map_or(true, |t| now.duration_since(t) >= Duration::from_secs(15));
            if allow { self.last = Some(now); }
            return json!(allow);
        }
        json!(active)
    }
}
static DISCOVERY: std::sync::Mutex<Discovery> =
    Mutex::new(Discovery { until: None, last: None, startup: Startup::Contacts,
        startup_id: String::new(), startup_retry: None, retried_missing: false });

fn run(app: &App, op: &str, p: V) -> ResultV {
    if op == "set_greeting_prompt" {
        let prompt = p["prompt"].as_str().ok_or("缺少模板")?.trim();
        *GREETING_PROMPT.lock().unwrap() = Some(if prompt.is_empty() {
            "结合当前岗位的 JD 和我的简历，用自然、礼貌的语气向招聘者打招呼，突出一项具体经验，控制在 80 字内。".to_owned()
        } else {
            prompt.to_owned()
        });
        return Ok(json!(true));
    }
    if op == "inbox_version" {return inbox::version(app);}
    if op=="message_sync_progress" { return Ok(conversations::progress()); }
    if op=="collect_messages" { return conversations::request(app,&p); }
    if op=="messages_done" { return conversations::finish(app,&p); }
    if op == "discover_jobs" { return lookup::request(app,&p); }
    if op == "discover_done" { return lookup::finish(p); }
    if matches!(op, "discovery" | "scan") {
        let enabled = if op == "discovery" { p["enabled"].as_bool() } else { None };
        let mut state = DISCOVERY.lock().unwrap();
        if op == "discovery" && p["once"] == true {
            if p["messages"]==true {
                if let Some(task)=conversations::claim(p["batchChats"]==true && p["safeUnread"]==true && p["allThreads"]==true,p["deepCapable"]==true){return Ok(task)}
            }
            if let Some(task) = lookup::claim(&mut state) { return Ok(task); }
            if p["messages"]==true && p["batchChats"]==true && p["safeUnread"]==true && p["allThreads"]==true {
                if let Some(task) = state.bootstrap(app,&p)? { return Ok(task); }
            }
        }
        if op == "scan" { return Ok(state.update(None, true)); }
        if !p.is_object() || (p.get("enabled").is_some() && enabled.is_none()) {
            return Err("expected {} or boolean enabled".into());
        }
        let active = state.control(enabled);
        drop(state);
        if enabled == Some(false) && p["blocked"] == true {
            let db = Connection::open(&app.path)?;
            let detail = match (p["http"].as_i64(), p["reason"].as_str()) {
                (Some(429), _) => "平台限流（429），请稍后再试",
                (Some(403), _) => "平台拒绝访问（403），请检查专窗",
                (Some(401), _) | (_, Some("login")) => "请在专窗登录 BOSS",
                (_, Some("verify")) => "请在专窗检查验证或访问限制",
                (_, Some("timeout")) => "推荐列表加载超时，请稍后重试",
                (_, Some("page" | "redirect")) => "推荐列表页面已变更或未响应，请检查专窗",
                _ => "请检查专用窗口、登录或验证状态",
            };
            connector::log(&db,"warning","采集停止",detail)?;
            connector::event(&db,"桌面端","推荐采集","停止原因",true,detail)?;
        }
        return Ok(active);
    }
    let db = Connection::open(&app.path)?;
    db.busy_timeout(Duration::from_secs(5))?;
    db.execute_batch("PRAGMA foreign_keys=ON")?;
    let id = p["id"].as_i64().unwrap_or_default();
    let s = |k: &str| p[k].as_str().unwrap_or("").trim();
    let exec = |sql: &str| db.execute(sql, [id]);
    let n=match op{
 "connector"=>return connector::snapshot(app,&db,s("action")),
 "batch_authorize"=>{let result=batch::run(&db,op,&p)?; *DETAIL_WAKE.0.lock().unwrap()=true; DETAIL_WAKE.1.notify_one(); return Ok(result)},
 "batch_preview"|"batch_pause"|"batch_skip"|"batch_reset_failed"|"batch_undo_skip"|"delivery_progress"|"claim_v3"=>return batch::run(&db,op,&p),
 "plan_rows"|"plan_save"|"plan_enqueue"=>return plans::run(&db,op,&p),
 "classification_rules"=>return agent::rules::load(&db),
 "save_classification_rules"=>return agent::rules::save(&db,&p),
 "agent_tool"=>return agent::run(&db,&p),
 "recruiter_avatar"=>return logos::avatar(&db,id),
 "logo"=>return logos::read(&db,id),
 "settings"=>return settings::read(&db),
 "configure"=>return settings::save(&db,&p),
 "pdf"=>return settings::pdf(s("data")),
 "session_list"=>{
   let mut q=db.prepare("SELECT s.id,coalesce((
     SELECT nullif(trim(json_extract(m.value,'$.content')),'') FROM json_each(s.history,'$.messages') m
     WHERE json_extract(m.value,'$.role')='user' AND json_type(m.value,'$.content')='text'
     ORDER BY m.key LIMIT 1),s.title) FROM assistant_sessions s ORDER BY s.updated DESC,s.rowid DESC")?;
   let rows=q.query_map([],|r|Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?})))?;
   return Ok(V::Array(rows.collect::<rusqlite::Result<Vec<_>>>()?))
 },
 "session_jobs"=>{
   let mut q=db.prepare("SELECT kind,job,draft FROM assistant_jobs WHERE session=?")?;
   let mut data=json!({"pool":[],"results":[],"drafts":{}});
   let mut rows=q.query([s("session")])?;
   while let Some(row)=rows.next()? {
     let job:i64=row.get(1)?;
     data[row.get::<_,String>(0)?].as_array_mut().unwrap().push(json!(job));
     if let Some(body)=row.get::<_,Option<String>>(2)? {data["drafts"][job.to_string()]=json!(body);}
   }
   return Ok(data)
 },
 "session_set_jobs"|"legacy_pool"=>{
   let tx=db.unchecked_transaction()?;
   let (session,kind)=if op=="legacy_pool" {
     db.execute("INSERT OR IGNORE INTO assistant_sessions VALUES('legacy','历史候选','{\"messages\":[],\"traces\":{}}',0)",[])?;
     ("legacy","pool")
   }else{(s("session"),s("kind"))};
   let ids=p["ids"].as_array().ok_or("缺少岗位列表")?;
   if kind=="results" && matches!(s("mode"), "search"|"plan"|"ignore") {
     db.execute("UPDATE assistant_sessions SET history=json_set(history,'$.mode',?,'$.view','results') WHERE id=?",params![s("mode"),session])?;
   }
   let values=serde_json::to_string(ids)?;
   db.execute("DELETE FROM assistant_jobs WHERE session=? AND kind=? AND job NOT IN (SELECT value FROM json_each(?))",params![session,kind,values])?;
   db.execute("INSERT OR IGNORE INTO assistant_jobs(session,kind,job) SELECT ?,?,id FROM jobs WHERE id IN (SELECT value FROM json_each(?))",params![session,kind,values])?;
   tx.commit()?;
   return Ok(V::Null)
 },
 "session_draft"=>db.execute("UPDATE assistant_jobs SET draft=? WHERE session=? AND kind='pool' AND job=?",params![p["body"].as_str().ok_or("缺少文案")?,s("session"),id])?,
 "session_read"=>return agent::trace::read(&db,s("session")),
 "trace_start"=>return Ok(json!(agent::trace::start(&db,&p)?)),
 "trace_finish"=>return agent::trace::finish(&db,&p),
 "session_save"=>{
   if s("session").is_empty() || !p["history"]["messages"].is_array(){return Err("无效会话".into())}
   db.execute("INSERT INTO assistant_sessions VALUES(?,?,?,(SELECT coalesce(max(updated),0)+1 FROM assistant_sessions)) ON CONFLICT(id) DO UPDATE SET history=excluded.history,updated=excluded.updated",
     params![s("session"),s("title"),p["history"].to_string()])?;
   return Ok(V::Null)
 },
 "session_delete"=>db.execute("DELETE FROM assistant_sessions WHERE id=?",[s("session")])?,
 "agent_chat"=>return settings::chat(&db,p),
 "ai"|"analysis"=>return settings::generate(&db,p,op=="analysis"),
 "info"=>return Ok(json!({"key":app.key,"path":app.path})),
 "inbox_page"|"inbox_ids"|"assistant_rows"|"explore_jobs"=>return inbox::query(&db,op,&p),
 "list"|"job_detail"=>{
 let mut q=db.prepare("SELECT json_object('id',id,'tags',(SELECT json_group_array(tag) FROM job_tags WHERE job_id=inbox.id),'unavailable',EXISTS(SELECT 1 FROM detail_requests WHERE job_id=inbox.id AND result='unavailable'),'title',title,'company',company,'salary',salary,'location',location,'experience',experience,'description',description,'url',url,'date',collected_at,'body',body,'browserSeen',first_seen,'resumeSeen',resume_seen,'appSent',case when status='sent' AND task IS NOT NULL then finished_at end,
 'progress',c.progress,'intent',c.intent,'replied',c.replied,'chatTime',nullif(c.last_ms,0)/1000,'initiator',c.initiator,
 'status',status,'contacted',contacted,'exchanged',json(CASE WHEN EXISTS(SELECT 1 FROM job_exchanges WHERE job_id=inbox.id) THEN 'true' ELSE 'false' END),'analysis',analysis,'task',task,'attachment',filename,'authorized',status='queued' AND authorized_until>unixepoch(),
 'recruiterName',r.display_name,'recruiterRole',r.role,'activityLabel',coalesce(r.activity_label,'未知'),'observedActivity',r.observed_activity,'observedAt',r.observed_at,'confirmed',confirmed_body,'result',result_detail,'ready',recruiter_key IS NOT NULL) FROM inbox LEFT JOIN recruiter_activity r ON r.job_id=inbox.id LEFT JOIN chat_summary c ON c.job_id=inbox.id WHERE inbox.id=?1 OR ?1 IS NULL ORDER BY id DESC")?;
 let mut rows=vec![];
 for row in q.query_map([(op=="job_detail").then_some(id)],|r|r.get::<_,String>(0))?{rows.push(serde_json::from_str::<V>(&row?)?)}
 if op=="job_detail" {return rows.pop().ok_or_else(||"岗位不存在".into())}
 logos::attach(&db,&mut rows)?;
 return Ok(V::Array(rows))
 },
 "greeting_usage"=>return batch::record_usage(&db,&p),
 "extension_event"=>return connector::extension_event(&db,&p),
 "jobs"|"lookup_jobs"|"message_jobs"=>{
 let mut matches=std::collections::BTreeSet::new();
 let mut added_messages=0;
 let mut contact_count=0;
 let mut imported_contacts=0;
 let mut ids = std::collections::BTreeSet::<i64>::new();
 let tx=db.unchecked_transaction()?;
 let incoming=if op=="message_jobs"{&p["jobs"]}else{&p};
 for j in incoming.as_array().ok_or("invalid jobs")?{
 if op=="jobs" && j["chatThread"].is_object() {
   conversations::save_open_chat(&tx,&j["chatThread"])?;
   continue
 }
 if op=="jobs" && j["chatRow"].is_object() {
   conversations::save_snapshot(&tx,&j["chatRow"])?;
   continue
 }
 let f=|k:&str|j[k].as_str().unwrap_or("").trim();
 let key=f("key");
 if op=="message_jobs" && !matches!(f("activity"),"contact"|"resume"){continue}
 if key.is_empty() && !f("logo").is_empty() {
   logos::register(&db,f("company"),f("logo"))?;
   continue
 }
 if key.is_empty()||!key.bytes().all(|c|c.is_ascii_alphanumeric()||b"_-".contains(&c)){continue}
 let activity = f("activity");
 if !activity.is_empty() {
   if !matches!(activity,"contact"|"resume") || f("boss").is_empty() || !f("title").is_empty() {continue}
   let matched:bool = db.query_row(
     "SELECT EXISTS(SELECT 1 FROM jobs WHERE platform='boss' AND job_key=? AND recruiter_key=?)",
     params![key,f("boss")],|r|r.get(0))?;
   if !matched {continue}
   matches.insert(key);
   added_messages+=conversations::observe(&tx,key,&j["chat"])?;
   if op=="message_jobs" && j["chat"]["messages"].as_array().is_some_and(|m| !m.is_empty()) {
     if let Some(reference)=p["confirmedRef"].as_str() {
       conversations::confirm_ref(&tx,reference,key,f("boss"))?;
     }
     tx.execute("INSERT OR REPLACE INTO chat_sync_state(job_id,unread) SELECT id,0 FROM jobs WHERE job_key=? AND platform='boss'",[key])?;
   }
 // Private messages never change job or delivery state, including old clients.
 if op=="message_jobs" || j.get("chat").is_some() {continue}
 }
 if j["contacted"]==true && j["contactCard"].is_object() {
   contact_count+=1;
   if !conversations::import_card(&tx,key,&j["contactCard"])? {continue}
   imported_contacts+=1;
 }
 if !f("title").is_empty(){
 let job_id:i64=db.query_row("INSERT INTO jobs(job_key,url,title,company,salary,location,experience,description,recruiter_key) VALUES(?,?,?,?,?,?,?,?,nullif(?,'')) ON CONFLICT(platform,job_key) DO UPDATE SET last_seen_at=CURRENT_TIMESTAMP,title=excluded.title,company=coalesce(nullif(excluded.company,''),company),salary=coalesce(nullif(excluded.salary,''),salary),location=coalesce(nullif(excluded.location,''),location),experience=coalesce(nullif(excluded.experience,''),experience),description=coalesce(nullif(excluded.description,''),description),recruiter_key=coalesce(excluded.recruiter_key,recruiter_key) RETURNING id",params![key,format!("https://www.zhipin.com/job_detail/{key}.html"),f("title"),f("company"),f("salary"),f("location"),f("experience"),f("description"),f("boss")],|r|r.get(0))?;
 agent::salary(&db,Some(key))?;
 ids.insert(job_id);
 recruiter::save(&tx,job_id,j)?;
 if let Some(tags) = j["tags"].as_array() {
   let mut add = tx.prepare_cached("INSERT OR IGNORE INTO job_tags(job_id,tag) VALUES(?,?)")?;
   for tag in tags.iter().take(64).filter_map(V::as_str).map(str::trim) {
     if !tag.is_empty() && tag.chars().count() <= 64 && !tag.chars().any(char::is_control) {
       add.execute(params![job_id,tag])?;
     }
   }
   storage::dedup_skill_tags(&tx,Some(job_id))?;
 }
 if !f("logo").is_empty() {
   let company:String=db.query_row("SELECT company FROM jobs WHERE platform='boss' AND job_key=?",[key],|r|r.get(0))?;
   logos::register(&db,&company,f("logo"))?;
 }
 }
 let exchanged = j["exchanged"] == true;
 if exchanged {
   db.execute("INSERT OR IGNORE INTO job_exchanges(job_id) SELECT id FROM jobs WHERE platform='boss' AND job_key=?",[key])?;
 }
 let signal = if activity.is_empty() && !exchanged { j["contacted"].as_bool() } else { Some(true) };
 if let Some(contact)=signal {
 db.execute("UPDATE jobs SET contacted=CASE WHEN contacted=1 THEN 1 ELSE ?1 END,
   first_seen=CASE WHEN ?1 THEN coalesce(first_seen,CURRENT_TIMESTAMP) ELSE first_seen END,
   resume_seen=CASE WHEN ?2 THEN coalesce(resume_seen,CURRENT_TIMESTAMP) ELSE resume_seen END
   WHERE platform='boss' AND job_key=?3",params![contact,activity=="resume",key])?;
 if contact {
   conversations::reconcile(&tx,Some(key))?;
   db.execute("UPDATE delivery_queue SET state='cancelled',authorized_until=0 WHERE job_id=(SELECT id FROM jobs WHERE platform='boss' AND job_key=?) AND state='queued'",[key])?; }
 }
 }
 if !ids.is_empty() {
   let titles:String=tx.query_row(
     "SELECT json_group_array(title) FROM jobs WHERE id IN (SELECT value FROM json_each(?))",
     [json!(ids).to_string()], |r| r.get(0))?;
   connector::log(&tx,"success","岗位同步",&titles)?;
   let _=connector::event(&tx,"桌面端","岗位库","已同步",false,&format!("最近一批共 {} 个岗位",ids.len()));
 }
 if (!ids.is_empty() && tx.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='pending_threads')",[],|r|r.get::<_,bool>(0))?) || incoming.as_array().unwrap().iter().any(|j| j["contactCard"].is_object() && j["contacted"]==true) {
   conversations::bind_pending(&tx)?;
 }
 if op=="message_jobs" {
   let rows=p["rows"].as_u64().unwrap_or_default();
   let clicked=if p["clicked"]==true {"是"}else{"否"};
   let panel=if p["panel"]==true {"已识别"} else {"未识别"};
   connector::log(&tx,if matches.is_empty(){"warning"}else{"success"},"私信同步",
     &format!("单次最多看到 {rows} 行，定位会话{clicked}，聊天窗口{panel}，提交 {} 条记录，匹配 {} 个岗位，新增 {added_messages} 条消息",incoming.as_array().unwrap().len(),matches.len()))?;
 }
 agent::fts::flush(&tx)?;
 tx.commit()?;
 if op=="message_jobs" {return Ok(json!(matches.len()))}
 if op=="lookup_jobs" { return Ok(json!(ids)); }
 if contact_count>0 && contact_count==incoming.as_array().unwrap().len() && incoming[0]["contactReceipt"]==true {
   return Ok(json!({"imported":imported_contacts}));
 }
 1
 },
 "save"=>db.execute("UPDATE jobs SET body=?2,draft_updated_at=CURRENT_TIMESTAMP WHERE id=?1",params![id,s("body")])?,
 "prioritize_detail"=>{
   let tx=db.unchecked_transaction()?;
   db.execute("DELETE FROM detail_requests WHERE job_id=?",[id])?;
   if !s("ticket").is_empty(){
     db.execute("INSERT INTO detail_requests(job_id,ticket) VALUES(?,?)",params![id,s("ticket")])?;
   }
   if db.execute("UPDATE jobs SET checked=-unixepoch() WHERE id=?",[id])?==0 {return Err("岗位不存在".into())}
   tx.commit()?;
   *DETAIL_WAKE.0.lock().unwrap() = true;
   DETAIL_WAKE.1.notify_one();
   1
 },
 "detail_status"=>{
   let (result,queued)=db.query_row("SELECT result,checked<0 FROM detail_requests JOIN jobs ON jobs.id=job_id WHERE job_id=? AND ticket=?",
      params![id,s("ticket")],|r|Ok((r.get::<_,Option<String>>(0)?,r.get::<_,bool>(1)?)))?;
   let message=result.as_deref().and_then(|value|value.strip_prefix("blocked:"));
   let result=if message.is_some(){Some("blocked")}else{result.as_deref()};
   if p["verbose"]!=true {return Ok(json!(result))}
   return Ok(match result {
     Some(value)=>json!({"phase":"done","result":value,"message":message}),
     None if queued=>json!({"phase":"queued","syncing":conversations::syncing()}),
     None=>json!({"phase":"reading"}),
   })
 },
 "detail_cancel"=>{
   let tx=db.unchecked_transaction()?;
   if tx.execute("UPDATE jobs SET checked=0 WHERE id=?1 AND checked<0 AND EXISTS(SELECT 1 FROM detail_requests WHERE job_id=?1 AND ticket=?2 AND result IS NULL)",params![id,s("ticket")])?==1 {
     tx.execute("DELETE FROM detail_requests WHERE job_id=?",[id])?;
   }
   tx.commit()?;
   1
 },
 "detail_done"=>{
   let tx=db.unchecked_transaction()?;
     let (level,detail)=match s("result") {
       "read"=>("success","已读取岗位详情"),
       "blocked"=>("error", match s("reason") {
         "login"=>"补采暂停，请在专窗登录 BOSS",
         "verify"=>"补采暂停，请在专窗检查验证或访问限制",
         "redirect"=>"补采暂停，页面跳转或岗位与目标不符",
         "timeout"=>"补采超时，12 秒内未读取到岗位详情",
         "sync"=>"已读取岗位详情，但保存失败，请检查 App 连接后重试",
         "page"=>"补采专窗已变更或页面未响应",
         "http"=>match p["http"].as_i64() {
           Some(401)=>"补采暂停，需要登录（401）",
           Some(403)=>"补采暂停，平台拒绝访问（403）",
           Some(429)=>"补采暂停，平台限流（429），请稍后再试",
           _=>"补采暂停，平台请求失败"
         },
         _=>"补采受阻，已停止"
       }),
       _ if p["unavailable"]==true=>("warning","岗位不可访问"),
       _=>("warning","未读取到岗位详情")
     };
   let result=match s("result") {
     "blocked"=>format!("blocked:{detail}"),
     "empty" if p["unavailable"]==true=>"unavailable".to_owned(),
     "empty"|"read"=>s("result").to_owned(),
     _=>return Ok(json!(false)),
   };
   let changed=tx.execute("UPDATE detail_requests SET result=? WHERE ticket=? AND result IS NULL",params![result,s("ticket")])?;
   if changed==1 {
     connector::log(&tx,level,"详情补采",detail)?;
   }
   tx.commit()?;
   changed
 },
 "detail"=>{
 let tx=db.unchecked_transaction()?;
 let row=db.query_row("UPDATE jobs SET checked=unixepoch() WHERE id=(
   SELECT id FROM jobs WHERE checked<0 ORDER BY checked DESC,id ASC LIMIT 1
 ) RETURNING id",[],|r|r.get::<_,i64>(0));
 let result=match row{Ok(k)=>{
   let (url,ticket)=db.query_row("SELECT url,(SELECT ticket FROM detail_requests WHERE job_id=?1 AND result IS NULL) FROM jobs WHERE id=?1",[k],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?)))?;
   if p["companyHint"] == true {
     let known:bool = db.query_row("SELECT trim(coalesce(company,''))<>'' FROM jobs WHERE id=?", [k], |r| r.get(0))?;
     json!({"url":url,"ticket":ticket,"hasCompany":known})
   } else if p["receipts"]==true && ticket.is_some(){json!({"url":url,"ticket":ticket})}else{url.into()}
 },Err(rusqlite::Error::QueryReturnedNoRows)=>V::Null,Err(e)=>return Err(e.into())};
 tx.commit()?;return Ok(result)
 },
 "confirm"=>return plans::enqueue(&db,id,s("body"),p["attach"]==true,None),
 "preview"=>return Ok(json!(db.query_row("SELECT image FROM delivery_queue WHERE id=?",[id],|r|r.get::<_,String>(0))?)),
 "ignored_ids"=>{
   let mut q=db.prepare("SELECT id FROM inbox WHERE status='ignored' AND id IN (SELECT value FROM json_each(?))")?;
   let ids=q.query_map([p["ids"].to_string()],|r|r.get::<_,i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
   return Ok(json!(ids))
 },
 "ignore"|"ignore_many"|"session_ignore"=>{
   let receipt = params![s("session"),s("request")];
   let tx = if op=="session_ignore" {
     if s("request").is_empty() || s("session").is_empty() {return Err("缺少确认标识".into())}
     let tx=db.unchecked_transaction()?;
     let mut q=db.prepare("SELECT result FROM assistant_receipts WHERE session=? AND request=?")?;
     if let Some(result)=q.query_map(receipt,|r|r.get::<_,String>(0))?.next() {
       return Ok(serde_json::from_str(&result?)?)
     }
     Some(tx)
   } else {None};
   let ids = if op=="ignore" { json!([id]) } else { p["ids"].clone() };
   if !ids.as_array().is_some_and(|items| !items.is_empty() && items.iter().all(V::is_i64)) {
     return Err("请选择岗位".into());
   }
   let values=ids.to_string();
   if tx.is_some() {
     let count:i64=db.query_row("SELECT count(*) FROM assistant_jobs WHERE session=? AND kind='results' AND job IN (SELECT value FROM json_each(?))",params![s("session"),values],|r|r.get(0))?;
     if count as usize != ids.as_array().unwrap().len(){return Err("确认项重复或不属于当前结果".into())}
   }
   let changed = db.execute(
     "UPDATE jobs SET ignored=1 WHERE id IN (SELECT id FROM inbox WHERE id IN (SELECT value FROM json_each(?)) AND status IN ('new','draft'))",
     [ids.to_string()])?;
   if let Some(tx)=tx {
     let mut q=db.prepare("SELECT id FROM inbox WHERE status='ignored' AND id IN (SELECT value FROM json_each(?)) ORDER BY id")?;
     let verified=q.query_map([values],|r|r.get::<_,i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
     db.execute("DELETE FROM assistant_jobs WHERE session=? AND job IN (SELECT value FROM json_each(?))",params![s("session"),json!(verified).to_string()])?;
     let result=json!({"changed":changed,"verified":verified});
     db.execute("INSERT INTO assistant_receipts(session,request,result) VALUES(?,?,?)",params![s("session"),s("request"),result.to_string()])?;
     tx.commit()?;
     return Ok(result)
   }
   if op=="ignore_many" {return Ok(json!(changed))}
   changed
 },
 "restore"=>exec("UPDATE jobs SET ignored=0 WHERE id=? AND ignored=1")?,
 "cancel"=>exec("UPDATE delivery_queue SET state='cancelled',authorized_until=0 WHERE job_id=? AND state IN ('queued','review')")?,
 "sent"=>exec("UPDATE delivery_queue SET state='sent',finished_at=CURRENT_TIMESTAMP WHERE job_id=? AND state='review'")?,
 "copy"=>{
 let text=s("text");
 if text.is_empty(){return Err("没有可复制的内容".into())}
 let mut child=Command::new("pbcopy").stdin(Stdio::piped()).spawn()?;
 child.stdin.as_mut().ok_or("无法连接系统剪贴板")?.write_all(text.as_bytes())?;
 if !child.wait()?.success(){return Err("复制到系统剪贴板失败".into())}
 1
 },
 "deep_report"=>return conversations::deep_report(&db),
 "conversation_list"=>return conversations::list(&db),
 "conversation_history"=>return conversations::history(&db,&p),
 "open_messages"=>{
 let result=Command::new("open").arg("https://www.zhipin.com/web/geek/chat?ka=header-message").status()?;
 if !result.success(){return Err("无法打开 BOSS 消息列表".into())}
 1
 },
 "open_chat"=>{
 let exchanged:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM job_exchanges WHERE job_id=?1 UNION ALL SELECT 1 FROM job_conversations WHERE job_id=?1 UNION ALL SELECT 1 FROM delivery_queue WHERE job_id=?1 AND state='review')",[id],|r|r.get(0))?;
 if !exchanged {return Err("未发现该岗位的沟通记录".into())}
 Command::new("open").arg("https://www.zhipin.com/web/geek/chat").spawn()?;1
 },
 "open"=>{
 let url=s("url");
 if !url.starts_with("https://www.zhipin.com/job_detail/"){return Err("只允许打开 BOSS 直聘岗位页面".into())}
 Command::new("open").arg(url).spawn()?;1
 },
 "claim"=>{
 let tx=db.unchecked_transaction()?;
 let task=db.query_row("UPDATE delivery_queue SET state='sending',claimed_at=CURRENT_TIMESTAMP,authorized_until=0
     WHERE id=(SELECT min(id) FROM eligible_queue WHERE authorized_until>unixepoch() AND id NOT IN (SELECT task FROM batch_tasks)) RETURNING id",[],|r|r.get::<_,i64>(0));
 let task=match task{Ok(t)=>t,Err(rusqlite::Error::QueryReturnedNoRows)=>return Ok(V::Null),Err(e)=>return Err(e.into())};
 let data=db.query_row("SELECT json_object('id',t.id,'url',j.url,'boss',t.recruiter_key,'body',t.confirmed_body,'title',j.title,'image',t.image) FROM delivery_queue t JOIN jobs j ON j.id=t.job_id WHERE t.id=?",[task],|r|r.get::<_,String>(0))?;
 tx.commit()?;return Ok(serde_json::from_str(&data)?)
 },
 "result"=>{
 let tx=db.unchecked_transaction()?;
 let precheck_failed=batch::receipt(&tx,id,&p)?;
 let archive=precheck_failed || s("state")=="skipped";
 if archive {
   let outcome=if precheck_failed { "failed" } else { "contacted" };
   tx.execute("INSERT INTO delivery_outcomes(task,outcome) SELECT id,? FROM delivery_queue WHERE id=? AND state='sending'",params![outcome,id])?;
 }
 let state=if archive { "cancelled" } else { s("state") };
 let changed=db.execute("UPDATE delivery_queue SET state=?,result_detail=?,finished_at=CURRENT_TIMESTAMP WHERE id=? AND state='sending' AND ? IN ('review','sent','skipped')",params![state,s("detail"),id,s("state")])?;
 let mut by_contact=false;
 if changed==1 && state=="review" {
   let key:String=tx.query_row("SELECT j.job_key FROM jobs j JOIN delivery_queue q ON q.job_id=j.id WHERE q.id=?",[id],|r|r.get(0))?;
   by_contact=conversations::reconcile(&tx,Some(&key))?>0;
 }
 if changed==1 && archive {
   tx.execute("UPDATE apply_plan_items SET status='removed' WHERE id=(SELECT item_id FROM delivery_queue WHERE id=?) AND status='pending'",[id])?;
 }
 if changed==1 && matches!(s("state"),"sent"|"skipped"){
 db.execute("UPDATE jobs SET contacted=1 WHERE id=(SELECT job_id FROM delivery_queue WHERE id=?)",[id])?;
 }
 if changed==1 {
   let (level,detail)=match state {
     "review" if by_contact=>("success","平台已沟通，投递执行成功"),
     "sent"=>("success","已观察到本人消息"),
     "cancelled" if precheck_failed=>("warning","发送前校验失败，未发送"),
     "cancelled"=>("info","已沟通，无需发送"),
     _=>("error","结果待核实")
   };
   connector::log(&tx,level,"投递",detail)?;
   let _=connector::event(&tx,"桌面端",&format!("投递 #{}",id),"投递结果",level=="error" || level=="warning",detail);
 }
 tx.commit()?;
 changed
 },
 _=>return Err("unknown operation".into())
 };
    if n == 0 {
        return Err("状态已变化或岗位资料不完整，请刷新".into());
    }
    Ok(json!(true))
}
#[tauri::command]
async fn agent_stream(app: tauri::State<'_, App>, p: V, channel: tauri::ipc::Channel<Option<String>>) -> Result<(), String> {
    let path = app.path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let db = Connection::open(path).map_err(|e| e.to_string())?;
        settings::stream_chat(&db, p, channel).map(|_| ()).map_err(|e| e.to_string())
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn call(app: tauri::State<'_, App>, op: String, p: V) -> Result<V, String> {
    let a = App {
        path: app.path.clone(),
        key: app.key.clone(),
    };
    tauri::async_runtime::spawn_blocking(move || run(&a, &op, p).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}
// Tauri panics on a failed setup hook inside the AppKit event loop. Reserve the
// extension port and prepare the database before running that loop instead.
fn prepare_app(
    dir: PathBuf,
    address: &str,
) -> Result<(App, tiny_http::Server), Box<dyn std::error::Error>> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let listener = std::net::TcpListener::bind(address).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AddrInUse {
            format!("本机端口 {address} 已被占用。请先退出旧版 Offer Deck 或其他正在运行的 Applyst 实例，再重新打开。")
        } else {
            format!("无法监听 {address}，请检查本机网络设置。{e}")
        }
    })?;
    let server = tiny_http::Server::from_listener(listener, None).map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir)?;
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
    let file = dir.join("token");
    if !file.try_exists()? {
        fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&file)?
            .write_all(uuid::Uuid::new_v4().to_string().as_bytes())?;
    }
    let key = fs::read_to_string(file)?;
    let path = storage::initialize(&dir)
        .map_err(|e| format!("无法初始化本地数据库。请保留应用数据目录以便排查。{e}"))?;
    Ok((App { path, key }, server))
}

fn main() -> std::process::ExitCode {
    let context = tauri::generate_context!();
    // Same macOS Application Support path as Tauri. Initialize before constructing
    // Tao: a modal alert after dropping an unstarted event loop can re-enter it.
    let startup = dirs::data_dir()
        .ok_or_else(|| Box::<dyn std::error::Error>::from("无法定位应用数据目录"))
        .and_then(|dir| prepare_app(dir.join(&context.config().identifier), "127.0.0.1:17639"));
    let (app, server) = match startup {
        Ok(ready) => ready,
        Err(error) => {
            eprintln!("Applyst 启动失败：{error}");
            if let Some(main) = objc2::MainThreadMarker::new() {
                use objc2_foundation::NSString;
                let _application = objc2_app_kit::NSApplication::sharedApplication(main);
                let alert = objc2_app_kit::NSAlert::new(main);
                alert.setMessageText(&NSString::from_str("无法启动 Applyst"));
                alert.setInformativeText(&NSString::from_str(&error.to_string()));
                alert.runModal();
            }
            return std::process::ExitCode::FAILURE;
        }
    };
    let desktop = match tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![call, agent_stream])
        .build(context)
    {
        Ok(desktop) => desktop,
        Err(error) => {
            eprintln!("Applyst 初始化窗口失败：{error}");
            return std::process::ExitCode::FAILURE;
        }
    };
    desktop.manage(App {
        path: app.path.clone(),
        key: app.key.clone(),
    });
    std::thread::spawn(move || {
        for req in server.incoming_requests() {
            extension_request(&app, req);
        }
    });
    desktop.run(|_, _| {});
    std::process::ExitCode::SUCCESS
}

#[test]
fn port_conflict_precedes_migration() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app");
    let old = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = old.local_addr().unwrap().to_string();
    let err = prepare_app(path.clone(), &address)
        .err()
        .unwrap()
        .to_string();
    assert!(err.contains("Offer Deck") && err.contains(&address));
    assert!(!path.exists());
    drop(old);
    let (app, _server) = prepare_app(path.clone(), &address).unwrap();
    assert!(app.path.exists());
    assert!(prepare_app(path, &address).is_err());
}

fn extension_request(app: &App, mut req: tiny_http::Request) {
    let mut body = String::new();
    let header = |name: &'static str| {
        req.headers()
            .iter()
            .find(|h| h.field.equiv(name))
            .map(|h| h.value.as_str())
    };
    let token = header("X-Token").unwrap_or("");
    let ok = !token.is_empty() && token == app.key;
    let op = req.url().trim_start_matches('/').to_string();
    if op == "pair" && req.method() == &tiny_http::Method::Post {
        let (code, out) = connector::pair(app, token).map_or((403, V::Null), |data| (200, data));
        let _ =
            req.respond(tiny_http::Response::from_string(out.to_string()).with_status_code(code));
        return;
    }
    let version = header("X-Applyst-Version");
    if ok && req.method() == &tiny_http::Method::Post
        && matches!(op.as_str(), "greeting_prompt" | "greeting")
    {
        let path = app.path.clone();
        std::thread::spawn(move || {
            let outcome = if op == "greeting_prompt" {
                GREETING_PROMPT.lock().unwrap().as_ref()
                    .map(|prompt| json!({"prompt":prompt,"requiresJob":true}))
                    .ok_or("App 正在加载模板，请稍后重新读取")
            } else {
                Connection::open(path).map_err(|_| "无法读取 App 配置")
                    .and_then(|db| settings::greeting(&db, req.as_reader()))
            };
            let (code, data) = match outcome {
                Ok(value) => (200, value),
                Err(error) => (400, json!({"error":error})),
            };
            let _ = req.respond(tiny_http::Response::from_string(data.to_string()).with_status_code(code));
        });
        return;
    }
    if ok
        && (matches!(op.as_str(), "claim_v3" | "claim_v2" | "detail_wait" | "jobs")
            || (matches!(op.as_str(), "ping" | "discovery") && version.is_some()))
    {
        connector::heartbeat(app, version);
    }
    if ok && op == "reload_check" && req.method() == &tiny_http::Method::Post {
        let guard = DETAIL_WAKE.0.lock().unwrap();
        RELOAD_PENDING.store(true, std::sync::atomic::Ordering::Relaxed);
        DETAIL_WAKE.1.notify_all();
        drop(guard);
        let _ = req.respond(tiny_http::Response::from_string("true"));
        return;
    }
    if ok && op == "detail_wait" {
        let supports_reload = header("X-Applyst-Reload") == Some("1");
        // Leave the HTTP loop available for uploads and delivery results.
        std::thread::spawn(move || {
            let (mut ready, _) = DETAIL_WAKE
                .1
                .wait_timeout_while(
                    DETAIL_WAKE.0.lock().unwrap(),
                    Duration::from_secs(18),
                    |v| !*v && !RELOAD_PENDING.load(std::sync::atomic::Ordering::Relaxed),
                )
                .unwrap();
            // Leave any simultaneous work notification for the next wait.
            let signal = if RELOAD_PENDING.swap(false, std::sync::atomic::Ordering::Relaxed) {
                if supports_reload { json!("reload") } else { json!(false) }
            } else {
                json!(std::mem::take(&mut *ready))
            };
            drop(ready);
            let _ = req.respond(tiny_http::Response::from_string(signal.to_string()));
        });
        return;
    }
    let discovery_post = matches!(op.as_str(), "discovery" | "discover_done" | "messages_done" | "extension_event" | "greeting_usage")
        && req.method() == &tiny_http::Method::Post;
    let (code, out) = if ok
        && (discovery_post
            || matches!(
                op.as_str(),
                "scan" | "jobs" | "detail" | "detail_done" | "claim_v3" | "claim_v2" | "result" | "ping"
            ))
        && req.body_length().unwrap_or(0) < 4000000
        && req.as_reader().read_to_string(&mut body).is_ok()
    {
        if op == "ping" {
            (200, json!(true))
        } else {
            match run(
                app,
                if op == "claim_v2" { "claim" } else { &op },
                serde_json::from_str(&body).unwrap_or_default(),
            ) {
                Ok(v) => (200, v),
                Err(e) => (400, json!(e.to_string())),
            }
        }
    } else {
        (403, V::Null)
    };
    let _ = req.respond(tiny_http::Response::from_string(out.to_string()).with_status_code(code));
}

#[test]
fn batch_ignore() {
    let app = App { path: std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()), key:String::new() };
    Connection::open(&app.path).unwrap().execute_batch(include_str!("../schema.sql")).unwrap();
    let call = |op,p| run(&app,op,p).unwrap();
    let jobs = json!([{"key":"a","title":"A"},{"key":"b","title":"B"},{"key":"c","title":"C","contacted":true}]);
    call("jobs", jobs.clone());
    call("save",json!({"id":2,"body":"草稿"}));
    let batch = json!({"ids":[1,2,2,3,999]});
    assert_eq!(call("ignore_many",batch.clone()),2);
    call("jobs",jobs);
    assert_eq!(call("ignore_many",batch.clone()),0);
    assert_eq!(call("ignored_ids",batch).as_array().unwrap().len(),2);
    let rows = call("list",V::Null);
    assert_eq!(rows[0]["status"],"contacted");
    assert_eq!(rows[1]["status"],"ignored");
    assert_eq!(rows[2]["status"],"ignored");
    call("restore",json!({"id":2}));
    assert_eq!(call("list",V::Null)[1]["status"],"draft");
    fs::remove_file(app.path).unwrap();
}

#[test]
fn workflow() {
    let app = App {
        path: std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()),
        key: String::new(),
    };
    Connection::open(&app.path)
        .unwrap()
        .execute_batch(include_str!("../schema.sql"))
        .unwrap();
    let call = |op, p| run(&app, op, p).unwrap();
    let history = json!({"messages":[{"role":"user","content":"**岗位**"}],"traces":{}});
    for session in ["one","two","one"] {
        call("session_save",json!({"session":session,"title":"岗位","history":history}));
    }
    let sessions = call("session_list", V::Null);
    assert_eq!(sessions.as_array().unwrap().len(),2);
    assert_eq!(sessions[0]["id"],"one");
    assert_eq!(sessions[0]["title"],"**岗位**");
    call("session_delete",json!({"session":"two"}));
    assert_eq!(call("session_read",json!({"session":"one"})),history);
    assert_eq!(call("session_list",V::Null).as_array().unwrap().len(),1);
    let job = json!([{"key":"j","title":"工程师","experience":"3-5年","boss":"hr"}]);
    call("jobs", job.clone());
    for kind in ["pool","results"] {
        call("session_set_jobs",json!({"session":"one","kind":kind,"ids":[1]}));
    }
    call("session_draft",json!({"session":"one","id":1,"body":"你好"}));
    call("legacy_pool",json!({"ids":[1]}));
    assert_eq!(call("session_jobs",json!({"session":"one"})),json!({"pool":[1],"results":[1],"drafts":{"1":"你好"}}));
    assert_eq!(call("session_jobs",json!({"session":"legacy"})),json!({"pool":[1],"results":[],"drafts":{}}));
    call("session_delete",json!({"session":"one"}));
    assert_eq!(call("session_jobs",json!({"session":"one"}))["pool"],json!([]));
    call("jobs",json!([{"key":"j","title":"工程师","tags":[" C++ ","SQL Server","java","Java","",null]}]));
    call("jobs",job.clone());
    let tagged = call("list",V::Null);
    let tags = tagged[0]["tags"].as_array().unwrap();
    assert_eq!(tags.len(),3);
    assert!(tags.contains(&json!("SQL Server")) && tags.contains(&json!("C++")));
    call("jobs",json!([{"company":"测试","logo":"//img.bosszhipin.com/a.png"}]));
    call("jobs",json!([{"key":"j","title":"工程师","company":"测试"}]));
    assert_eq!(call("list",V::Null)[0]["logo"],1);
    call("jobs",json!([{"key":"j","title":"工程师","logo":"//img.bosszhipin.com/new.png"}]));
    assert_eq!(call("list",V::Null)[0]["logo"],2);
    call("jobs", job);
    assert_eq!(call("list", V::Null).as_array().unwrap().len(), 1);
    assert_eq!(call("list", V::Null)[0]["experience"], "3-5年");
    call("jobs", json!([{"key":"j","title":"工程师","description":"JD","contacted":false}]));
    let mut discovery = Discovery::default();
    assert_eq!(discovery.control(None), false);
    assert_eq!(discovery.control(Some(true)), true);
    let until = discovery.until;
    assert_eq!(discovery.control(Some(true)), true);
    assert_eq!(discovery.until, until);
    assert_eq!(discovery.control(Some(false)), false);
    assert_eq!(discovery.update(None,true), false);
    assert_eq!(discovery.control(Some(true)), true);
    assert_eq!(discovery.update(None,true), true);
    assert_eq!(discovery.update(None,true), false);
    assert_eq!(discovery.update(Some(false),false), false);
    assert_eq!(call("detail", V::Null), V::Null);
    call("jobs", json!([{"key":"j","title":"工程师","salary":"20-30K"}]));
    assert_eq!(call("list", V::Null)[0]["description"], "JD");
    let p = json!({"id":1,"body":"hello"});
    call("save", p.clone());
    assert_eq!(call("claim", V::Null), V::Null);
    call("confirm", p.clone());
    assert!(run(&app, "confirm", p.clone()).is_err());
    call("save", json!({"id":1,"body":"changed"}));
    assert_eq!(call("claim", V::Null), V::Null);
    assert!(run(&app,"authorize", json!({"id":1})).is_err());
    assert_eq!(call("claim_v3",V::Null),V::Null);
    // Simulate a pre-upgrade task already claimed by a legacy extension.
    Connection::open(&app.path).unwrap().execute("UPDATE delivery_queue SET state='sending' WHERE id=1",[]).unwrap();
    assert_eq!(call("claim", V::Null), V::Null);
    call("result", json!({"id":1,"state":"review"}));
    call("sent", p);
    assert_eq!(call("list", V::Null)[0]["status"], "sent");
    call("jobs", json!([{"key":"next","title":"开发","boss":"abc"}]));
    assert_eq!(call("detail",json!({"manualOnly":true})),V::Null);
    call("prioritize_detail",json!({"id":1}));
    assert_eq!(call("detail",json!({"manualOnly":true})),"https://www.zhipin.com/job_detail/j.html");
    let batch=json!({"id":1,"ticket":"test"});
    let verbose=json!({"id":1,"ticket":"test","verbose":true});
    call("prioritize_detail",batch.clone());
    assert_eq!(call("detail_status",verbose.clone())["phase"],"queued");
    call("detail_cancel",json!({"id":1,"ticket":"stale"}));
    assert_eq!(call("detail_status",verbose.clone())["phase"],"queued");
    call("detail_cancel",batch.clone());
    assert_eq!(call("detail",json!({"receipts":true})),V::Null);
    call("prioritize_detail",batch.clone());
    let task = call("detail",json!({"manualOnly":true,"receipts":true,"companyHint":true}));
    assert_eq!(task["ticket"],"test");
    call("detail_cancel",batch.clone());
    assert_eq!(call("detail_status",verbose.clone())["phase"],"reading");
    assert_eq!(task["hasCompany"],true);
    assert_eq!(call("detail_status",batch.clone()),V::Null);
    call("detail_done",json!({"ticket":"test","result":"empty"}));
    assert_eq!(call("detail_status",batch.clone()),"empty");
    call("prioritize_detail",batch.clone());
    call("detail",json!({"receipts":true}));
    call("detail_done",json!({"ticket":"test","result":"empty","unavailable":true}));
    assert_eq!(call("detail_status",batch.clone()),"unavailable");
    call("prioritize_detail",batch.clone());
    call("detail",json!({"receipts":true}));
    call("detail_done",json!({"ticket":"test","result":"blocked","reason":"http","http":429}));
    assert_eq!(call("detail_status",batch),"blocked");
    let status=call("detail_status",verbose);
    assert_eq!(status["phase"],"done");
    assert_eq!(status["result"],"blocked");
    assert!(status["message"].as_str().unwrap().contains("429"));
    let log:String=Connection::open(&app.path).unwrap().query_row(
        "SELECT detail FROM extension_log WHERE task='详情补采' ORDER BY id DESC LIMIT 1",
        [], |r| r.get(0)).unwrap();
    assert!(log.contains("429"));
    assert_eq!(
        call("detail", V::Null),
        V::Null
    );
    assert!(run(&app,"open_chat",json!({"id":2})).is_err());
    let q = json!({"id":2,"body":"你好","attach":true});
    call("save", q.clone());
    assert!(run(&app, "confirm", q.clone()).is_err());
    let db = Connection::open(&app.path).unwrap();
    db.execute("UPDATE preferences SET image='first',filename='A.pdf'", [])
        .unwrap();
    call("confirm", q.clone());
    db.execute("UPDATE preferences SET image='second'", [])
        .unwrap();
    assert_eq!(call("preview", q.clone()), "first");
    assert!(run(&app,"authorize", q.clone()).is_err());
    call(
        "jobs",
        json!([{"key":"next","contacted":true},{"key":"unseen","contacted":true}]),
    );
    assert_eq!(call("claim", V::Null), V::Null);
    call("jobs", json!([{"key":"next","contacted":false}]));
    let rows = call("list", V::Null);
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["title"], "开发");
    assert_eq!(rows[0]["status"], "contacted");
    assert_eq!(call("job_detail",json!({"id":2}))["exchanged"],false);
    call("jobs",json!([{"key":"next","exchanged":true,"contacted":true}]));
    call("jobs",json!([{"key":"next","contacted":false}]));
    let detail=call("job_detail",json!({"id":2}));
    assert_eq!(detail["exchanged"],true);
    assert_eq!(detail["contacted"],1);
    assert!(detail["resumeSeen"].is_null());
    call("jobs",json!([{"key":"next","boss":"wrong","activity":"resume"}]));
    assert_eq!(call("list",V::Null)[0]["status"],"contacted");
    call("jobs",json!([{"key":"next","boss":"abc","activity":"resume"}]));
    call("jobs",json!([{"key":"next","boss":"abc","activity":"contact"}]));
    let synced = call("list",V::Null);
    assert_eq!(synced[0]["status"],"sent");
    assert!(synced[0]["resumeSeen"].is_string());
    assert!(synced[0]["task"].is_null());
    assert!(run(&app, "confirm", q).is_err());
    fs::remove_file(app.path).unwrap();
}

#[test]
fn confirmed_ignore_replay() {
    let app = App { path: std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()), key:String::new() };
    Connection::open(&app.path).unwrap().execute_batch(include_str!("../schema.sql")).unwrap();
    let call = |op,p| run(&app,op,p).unwrap();
    call("jobs",json!([{"key":"a","title":"A"},{"key":"b","title":"B"},{"key":"c","title":"C","contacted":true}]));
    for session in ["a","b"] {
        call("session_save",json!({"session":session,"title":"test","history":{"messages":[]}}));
    }
    for kind in ["results","pool"] {
        call("session_set_jobs",json!({"session":"a","kind":kind,"ids":[1,3]}));
    }
    let request=json!({"session":"a","request":"one","ids":[1,3]});
    assert!(run(&app,"session_ignore",json!({"session":"a","request":"one","ids":[1,2]})).is_err());
    let receipt=call("session_ignore",request.clone());
    assert_eq!(receipt,json!({"changed":1,"verified":[1]}));
    assert!(run(&app,"session_ignore",json!({"session":"b","request":"one","ids":[1]})).is_err());
    call("restore",json!({"id":1}));
    assert_eq!(call("session_ignore",request),receipt);
    assert_eq!(call("ignored_ids",json!({"ids":[1,2,3]})),json!([]));
    assert_eq!(call("session_jobs",json!({"session":"a"})),json!({"pool":[3],"results":[3],"drafts":{}}));
    std::fs::remove_file(app.path).unwrap();
}

#[test]
fn startup_requires_current_contacts_and_preserves_legacy_discovery() {
    let dir=tempfile::tempdir().unwrap();
    let app=App{path:storage::initialize(dir.path()).unwrap(),key:String::new()};
    let mut state=Discovery::default();
    assert!(state.bootstrap(&app,&json!({})).unwrap().is_none());
    let request=json!({"bootstrap":true});
    let command=state.bootstrap(&app,&request).unwrap().unwrap();
    let id=command["startupContacts"].as_str().unwrap();
    assert_eq!(state.bootstrap(&app,&json!({"bootstrap":true,"contactsReady":"old"})).unwrap().unwrap()["startupDeferred"],true);
    assert!(matches!(state.startup,Startup::Contacts));
    let receipt=run(&app,"jobs",json!([
        {"key":"valid","contacted":true,"contactReceipt":true,"contactCard":{"title":"QA","company":"C"}},
        {"key":"missing","contacted":true,"contactCard":{}}
    ])).unwrap();
    assert_eq!(receipt["imported"],1);
    state.bootstrap(&app,&json!({"bootstrap":true,"contactsReady":id,"paused":true})).unwrap();
    assert!(matches!(state.startup,Startup::Messages));
    state.finish_startup(None);
    assert_eq!(state.bootstrap(&app,&request).unwrap().unwrap()["startupDeferred"],true);
    let partial=json!({"absent":2});
    state.finish_startup(Some(&partial));
    assert!(matches!(state.startup,Startup::Messages));
    state.finish_startup(Some(&partial));
    assert!(state.bootstrap(&app,&request).unwrap().is_none());
}
