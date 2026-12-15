use super::*;

pub fn observe(db: &Connection, key: &str, chat: &V) -> rusqlite::Result<usize> {
    let mut added = 0;
    let Some(side @ ("me" | "boss")) = chat["last"].as_str() else {
        return Ok(0);
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    let time = |field: &str| {
        chat[field]
            .as_i64()
            .filter(|t| (1_000_000_000_000..=now + 5000).contains(t))
            .unwrap_or(0)
    };
    let (mine, peer, at) = (time("mine"), time("peer"), time("at"));
    let first = chat["first"]
        .as_str()
        .filter(|s| matches!(*s, "me" | "boss"));
    let intent = match chat["intent"].as_str() {
        Some(s @ ("invite" | "decline")) => Some(s),
        _ if side == "boss" || chat.get("peer").is_some() => Some("unknown"),
        _ => None,
    };
    let receipt = time("receipt");
    db.execute("INSERT INTO job_conversations(job_id,initiator,last_side,last_ms,mine_ms,peer_ms,seen,replied,intent_code,receipt_ms)
      SELECT id,?2,?3,?4,?5,?6,?7,?8,?9,?10 FROM jobs WHERE platform='boss' AND job_key=?1
      ON CONFLICT(job_id) DO UPDATE SET
      initiator=coalesce(initiator,excluded.initiator),
      last_side=iif(excluded.last_ms>=last_ms,excluded.last_side,last_side),
      last_ms=max(last_ms,excluded.last_ms),
      seen=CASE WHEN excluded.mine_ms>mine_ms THEN excluded.seen
                WHEN excluded.mine_ms=mine_ms THEN seen OR excluded.seen ELSE seen END,
      replied=replied OR excluded.replied OR (mine_ms>0 AND excluded.peer_ms>mine_ms)
         OR (excluded.mine_ms>0 AND peer_ms>excluded.mine_ms),
      intent_code=CASE WHEN excluded.peer_ms>=peer_ms AND excluded.intent_code IS NOT NULL
                  THEN excluded.intent_code ELSE intent_code END,
      mine_ms=max(mine_ms,excluded.mine_ms),peer_ms=max(peer_ms,excluded.peer_ms),
      receipt_ms=max(receipt_ms,excluded.receipt_ms)",
      params![key,first,side,at,mine,peer,chat["read"]==true,chat["replied"]==true,intent,
        if receipt<=mine {receipt} else {0}])?;
    if let Some(messages) = chat["messages"].as_array() {
        let mut insert = db.prepare_cached(
            "INSERT INTO conversation_messages(job_id,message_key,sender,sent_ms,body)
          SELECT id,?2,?3,?4,?5 FROM jobs WHERE platform='boss' AND job_key=?1
          ON CONFLICT(job_id,message_key) DO UPDATE SET body=excluded.body
          WHERE ?6 IS NOT NULL AND body=?6 AND sender=excluded.sender",
        )?;
        for m in messages.iter().take(50) {
            let Some(sender @ ("me" | "boss")) = m["sender"].as_str() else {
                continue;
            };
            let Some(body) = m["text"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.chars().count() <= 2000)
            else {
                continue;
            };
            let sent = m["at"]
                .as_i64()
                .filter(|t| (1_000_000_000_000..=now + 5000).contains(t))
                .unwrap_or(0);
            let identity = match m["key"]
                .as_str()
                .filter(|k| !k.is_empty() && k.len() <= 128)
            {
                Some(k) => format!("id:{k}"),
                None => format!("{sender}:{sent}:{body}"),
            };
            let legacy = m["legacy"].as_str().filter(|s| !s.is_empty() && *s != body);
            if let Some(old) = legacy {
                if !identity.starts_with("id:") {
                    db.execute("UPDATE conversation_messages SET body=?1,message_key=?2
                      WHERE job_id=(SELECT id FROM jobs WHERE job_key=?3 AND platform='boss')
                      AND message_key=?4 AND sender=?5 AND sent_ms=?6 AND body=?7
                      AND NOT EXISTS(SELECT 1 FROM conversation_messages m WHERE m.job_id=conversation_messages.job_id AND m.message_key=?2)",
                      params![body,identity,key,format!("{sender}:{sent}:{old}"),sender,sent,old])?;
                }
            }
            added += insert.execute(params![key, identity, sender, sent, body, legacy])?;
        }
    }
    if receipt > 0 {
        reconcile(db, key)?;
    }
    Ok(added)
}

// Also run when a delayed worker result moves sending to review.
pub fn reconcile(db: &Connection, key: &str) -> rusqlite::Result<()> {
    let mut stmt = db.prepare(
        "UPDATE delivery_queue SET state='sent',
      result_detail='已自动核实本人招呼回执'
      WHERE state='review' AND account_key='local' AND image='' AND id IN (
        SELECT q.id FROM delivery_queue q JOIN batch_tasks b ON b.task=q.id
        JOIN jobs j ON j.id=q.job_id AND j.recruiter_key=q.recruiter_key
        JOIN job_conversations c ON c.job_id=j.id
        WHERE j.platform='boss' AND j.job_key=? AND b.use_default=1 AND b.attempted=1
        AND c.receipt_ms BETWEEN unixepoch(q.claimed_at)*1000 AND
          min(unixepoch(q.finished_at)+2,unixepoch(q.claimed_at)+60)*1000
      ) RETURNING id",
    )?;
    let ids = stmt
        .query_map([key], |r| r.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in ids {
        db.execute(
            "UPDATE batch_tasks SET stages='会话 已确认 · 文字 已确认 · 附件 未执行' WHERE task=?",
            [id],
        )?;
    }
    Ok(())
}

#[test]
fn chat_reconciliation() {
    let dir = tempfile::tempdir().unwrap();
    let app = App {
        path: dir.path().join("applyst.db"),
        key: String::new(),
    };
    let db = Connection::open(&app.path).unwrap();
    // Simulate reopening a copy of the pre-chat schema.
    let schema = include_str!("../schema.sql");
    db.execute_batch(
        schema
            .split("CREATE TABLE IF NOT EXISTS job_conversations")
            .next()
            .unwrap(),
    )
    .unwrap();
    let call = |op, p| run(&app, op, p).unwrap();
    call("jobs", json!([{"key":"job","boss":"b","title":"Dev"}]));
    db.execute_batch("INSERT INTO delivery_queue(job_id,title,company,recruiter_key,confirmed_body,state,claimed_at,finished_at)
        VALUES(1,'Dev','','b','default','review',datetime('now','-15 seconds'),datetime('now','-5 seconds'));
        INSERT INTO batch_tasks(task,day,use_default,expires,attempted) VALUES(1,date('now'),1,0,1);").unwrap();
    db.execute_batch(schema).unwrap();
    db.execute_batch(schema).unwrap();
    let now: i64 = db
        .query_row("SELECT unixepoch()*1000", [], |r| r.get(0))
        .unwrap();
    let detail = || call("job_detail", json!({"id":1}));
    let report = |boss: &str, at: i64| {
        call(
            "jobs",
            json!([{"key":"job","boss":boss,"activity":"contact",
        "chat":{"last":"me","at":at,"receipt":at,"mine":at}}]),
        )
    };
    report("other", now - 10000);
    assert!(detail()["progress"].is_null());
    report("b", now - 50000);
    assert_eq!(detail()["status"], "review");
    db.execute("UPDATE batch_tasks SET use_default=0", [])
        .unwrap();
    report("b", now - 10000);
    assert_eq!(detail()["status"], "review");
    db.execute("UPDATE batch_tasks SET use_default=1", [])
        .unwrap();
    report("b", now - 10000);
    assert_eq!(detail()["status"], "sent");
    call(
        "jobs",
        json!([{"key":"job","boss":"b","activity":"contact",
        "chat":{"last":"boss","peer":now,"at":now,"intent":"invite"}}]),
    );
    report("b", now - 10000);
    assert_eq!(detail()["progress"], "可继续沟通");
    for filter in ["可继续沟通", "待我回复", "对方已回复", "疑似拒绝"] {
        let page = call(
            "inbox_page",
            json!({"folder":"all","filters":{"progress":filter}}),
        );
        assert_eq!(page["count"], if filter == "疑似拒绝" { 0 } else { 1 });
    }
    call("jobs", json!([{"key":"job","boss":"new","title":"Dev"}]));
    assert!(detail()["progress"].is_null());
}

pub fn list(db: &Connection) -> ResultV {
    let mut data=inbox::records(db.prepare("SELECT json_object('id',j.id,'title',j.title,'company',j.company,
       'recruiter',r.display_name,'role',r.role,'progress',coalesce(c.progress,'已沟通'),'at',coalesce(c.last_ms,0)/1000,
       'incomingUnread',json(iif(s.unread=1,'true','false')),'replyState',CASE WHEN s.unread=1 THEN '未读' WHEN c.last_side='boss' THEN '待回复'
          WHEN c.seen=1 THEN '已读' WHEN c.last_side='me' THEN '未读' END,
       'avatarId',(SELECT id FROM recruiter_avatars WHERE recruiter_key=j.recruiter_key),
       'preview',(SELECT substr(m.body,1,90) FROM conversation_messages m WHERE m.job_id=j.id
          AND m.sent_ms>=c.last_ms AND m.sender=c.last_side ORDER BY m.sent_ms DESC,m.id DESC LIMIT 1))
       FROM jobs j LEFT JOIN chat_summary c ON c.job_id=j.id LEFT JOIN chat_sync_state s ON s.job_id=j.id
       LEFT JOIN recruiter_profiles r ON r.job_id=j.id
       WHERE s.unread=1 OR j.contacted=1 OR c.job_id IS NOT NULL ORDER BY c.last_ms DESC,j.first_seen DESC,j.id DESC")?,[])?;
    let mut q=db.prepare("SELECT id,meta FROM pending_threads ORDER BY id DESC")?;
    for row in q.query_map([],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?)))? {
        let (id,raw)=row?;
        let mut t:V=serde_json::from_str(&raw)?;
        t["id"]=json!(-id);
        data.as_array_mut().unwrap().push(t);
    }
    data.as_array_mut().unwrap().sort_by_key(|v|std::cmp::Reverse(v["at"].as_i64().unwrap_or(0)));
    Ok(data)
}

pub fn history(db: &Connection, p: &V) -> ResultV {
    let id = p["id"].as_i64().ok_or("缺少岗位编号")?;
    let limit = p["limit"].as_i64().unwrap_or(60).clamp(1, 10000);
    let tx = db.unchecked_transaction()?;
    if id<0 {
        let mut entries=inbox::records(tx.prepare("SELECT json_object('id',id,'text',message->>'text',
          'sender',message->>'sender','at',coalesce(message->>'at',0)/1000) FROM pending_messages
          WHERE thread_id=? AND (?=0 OR message->>'sender'='boss') ORDER BY id DESC LIMIT ?")?,
          params![id.checked_neg().ok_or("会话编号无效")?,p["repliesOnly"]==true,limit+1])?;
        let items=entries.as_array_mut().unwrap();
        let more=items.len()>limit as usize;
        items.truncate(limit as usize);
        items.reverse();
        return Ok(json!({"id":id,"messages":entries,"more":more}));
    }
    let mut data:V=serde_json::from_str(&tx.query_row("SELECT json_object('id',j.id,'title',j.title,'company',j.company,
       'recruiter',r.display_name,'role',r.role,'progress',c.progress,'intent',c.intent)
       FROM jobs j LEFT JOIN chat_summary c ON c.job_id=j.id LEFT JOIN recruiter_profiles r ON r.job_id=j.id WHERE j.id=?",
       [id],|r|r.get::<_,String>(0))?)?;
    let mut rows = inbox::records(
        tx.prepare(
            "SELECT json_object('id',id,'sender',sender,'at',sent_ms/1000,'text',body)
       FROM conversation_messages WHERE job_id=?1 AND (?2=0 OR sender='boss')
       ORDER BY sent_ms DESC,id DESC LIMIT ?3",
        )?,
        params![id, p["repliesOnly"] == true, limit + 1],
    )?;
    let items = rows.as_array_mut().unwrap();
    data["more"] = json!(items.len() > limit as usize);
    items.truncate(limit as usize);
    items.reverse();
    data["messages"] = rows;
    tx.commit()?;
    Ok(data)
}

#[test]
fn message_sync_is_atomic_and_scoped() {
    let dir = tempfile::tempdir().unwrap();
    let app = App {
        path: dir.path().join("applyst.db"),
        key: String::new(),
    };
    let db = Connection::open(&app.path).unwrap();
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    let call = |op, p| run(&app, op, p).unwrap();
    call(
        "jobs",
        json!([{"key":"a","boss":"b","title":"A"},{"key":"c","boss":"b","title":"C"}]),
    );
    let input = json!([{"key":"a","boss":"b","activity":"contact","chat":{"last":"boss","messages":[
      {"key":"1","sender":"me","text":"您好"},{"key":"2","sender":"boss","text":"方便面试吗"}]}}]);
    db.execute_batch("CREATE TRIGGER fail_sync BEFORE UPDATE OF contacted ON jobs BEGIN SELECT RAISE(ABORT,'rollback'); END;").unwrap();
    assert!(run(&app, "jobs", input.clone()).is_err());
    assert_eq!(call("conversation_list", json!({})), json!([]));
    db.execute_batch("DROP TRIGGER fail_sync").unwrap();
    call("jobs", input.clone());
    call("jobs", input);
    assert_eq!(
        call("conversation_list", json!({}))[0]["preview"],
        "方便面试吗"
    );
    assert_eq!(
        call("conversation_history", json!({"id":1}))["messages"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        call("conversation_history", json!({"id":1,"repliesOnly":true}))["messages"][0]["text"],
        "方便面试吗"
    );
    assert_eq!(
        call("conversation_history", json!({"id":2}))["messages"],
        json!([])
    );
    call("jobs", json!([{"key":"a","boss":"new","title":"A"}]));
    assert_eq!(
        call("conversation_history", json!({"id":1}))["messages"],
        json!([])
    );
}

struct Scan {
    targets: V,
    ticket: String,
    claimed: bool,
    synced: std::collections::HashSet<String>,
    sender: std::sync::mpsc::Sender<Option<Result<V, String>>>,
}
static SCAN: Mutex<Option<Scan>> = Mutex::new(None);

// Compare the list preview without copying saved conversation text into the page.
fn preview_hash(text: &str) -> String {
    let compact: String = text
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '\u{200b}')
        .collect();
    let hash = compact
        .as_bytes()
        .iter()
        .fold(0xcbf29ce484222325u64, |h, b| {
            (h ^ u64::from(*b)).wrapping_mul(0x100000001b3)
        });
    format!("{hash:x}")
}

fn sync_targets(db: &Connection) -> ResultV {
    let mut query = db.prepare(
        "SELECT j.job_key,j.recruiter_key,j.company,j.title,r.display_name,
      count(*) OVER (PARTITION BY j.company,r.display_name),c.last_side,c.seen,
      (SELECT m.body FROM conversation_messages m JOIN chat_sync_state s ON s.job_id=m.job_id AND s.unread=0 WHERE m.job_id=j.id
        AND m.sent_ms>=c.last_ms AND m.sender=c.last_side ORDER BY m.sent_ms DESC,m.id DESC LIMIT 1)
      FROM jobs j LEFT JOIN recruiter_profiles r ON r.job_id=j.id
      LEFT JOIN job_conversations c ON c.job_id=j.id
      WHERE j.platform='boss' AND length(j.recruiter_key)>0",
    )?;
    let rows=query.query_map([],|r|{
        let mut item=json!({"key":r.get::<_,String>(0)?,"boss":r.get::<_,String>(1)?,
          "company":r.get::<_,String>(2)?,"title":r.get::<_,String>(3)?,
          "name":r.get::<_,Option<String>>(4)?,"unique":r.get::<_,i64>(5)?==1});
        if let Some(body)=r.get::<_,Option<String>>(8)? {
            item["saved"]=json!({"hash":preview_hash(&body),"side":r.get::<_,String>(6)?,"read":r.get::<_,bool>(7)?});
        }
        Ok(item)
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(V::Array(rows))
}

pub fn request(app: &App, p: &V) -> ResultV {
    if p.get("id").is_some() {
        return Err("请更新 App 后使用批量同步".into());
    }
    let db = Connection::open(&app.path)?;
    let mut targets = sync_targets(&db)?;
    let mut pending_refs=db.prepare("SELECT ref FROM pending_threads")?;
    for reference in pending_refs.query_map([],|r|r.get::<_,String>(0))? {
        targets.as_array_mut().unwrap().push(json!({"pendingRef":reference?}));
    }
    let (sender, receiver) = std::sync::mpsc::channel();
    {
        let mut pending = SCAN.lock().unwrap();
        if pending.is_some() {
            return Err("消息采集正在进行".into());
        }
        *pending = Some(Scan {
            targets,
            ticket: uuid::Uuid::new_v4().to_string(),
            claimed: false,
            synced: Default::default(),
            sender,
        });
    }
    *DETAIL_WAKE.0.lock().unwrap() = true;
    DETAIL_WAKE.1.notify_one();
    let result = loop {
        match receiver.recv_timeout(Duration::from_secs(60)) {
            Ok(None) => continue,
            Ok(Some(result)) => break result,
            Err(_) => break Err("同步中断，已保存完成的会话。请检查 Chrome 和扩展版本".to_owned()),
        }
    };
    *SCAN.lock().unwrap() = None;
    Ok(result?)
}

pub fn claim(batch: bool) -> Option<V> {
    let mut pending = SCAN.lock().unwrap();
    let scan = pending.as_mut()?;
    if scan.claimed || !batch {
        return None;
    }
    scan.claimed = true;
    Some(json!({"allThreads":true,"messageTicket":scan.ticket,"targets":scan.targets}))
}

pub fn finish(app: &App, p: &V) -> ResultV {
    let mut pending = SCAN.lock().unwrap();
    let scan = pending
        .as_mut()
        .filter(|s| s.claimed && p["ticket"] == s.ticket)
        .ok_or("同步任务已失效")?;
    if p["partial"] == true {
        if let Some(thread)=p.get("thread") {
            let db=Connection::open(&app.path)?;
            db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")?;
            let tx=db.unchecked_transaction()?;
            let saved=save_thread(&tx,thread)?;
            tx.commit()?;
            if let Some(identity)=saved { scan.synced.insert(identity); }
        }
        if let Some(flags) = p["unread"].as_array() {
            let db = Connection::open(&app.path)?;
            let tx = db.unchecked_transaction()?;
            for flag in flags {
                if scan.targets.as_array().unwrap().iter().any(|t| t["key"] == flag["key"] && t["boss"] == flag["boss"]) {
                    tx.execute("INSERT OR REPLACE INTO chat_sync_state(job_id,unread)
                      SELECT id,1 FROM jobs WHERE platform='boss' AND job_key=? AND recruiter_key=?",
                      params![flag["key"].as_str(),flag["boss"].as_str()])?;
                }
            }
            tx.commit()?;
        }
        if let Some(photo) = p.get("portrait") {
            if scan
                .targets
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t["key"] == photo["key"] && t["boss"] == photo["boss"])
            {
                if let (Some(key), Some(boss), Some(url)) = (
                    photo["key"].as_str(),
                    photo["boss"].as_str(),
                    photo["source"].as_str(),
                ) {
                    let db = Connection::open(&app.path)?;
                    logos::register_avatar(&db, key, boss, url)?;
                }
            }
        }
        let mut payload = p.clone();
        let rows = payload["jobs"].as_array_mut().ok_or("缺少消息")?;
        rows.retain(|row| {
            scan.targets
                .as_array()
                .unwrap()
                .iter()
                .any(|t| row["key"] == t["key"] && row["boss"] == t["boss"])
                && row["chat"]["messages"]
                    .as_array()
                    .is_some_and(|m| !m.is_empty())
        });
        if let Some(first) = rows.first() {
            let key = first["key"].as_str().ok_or("岗位无效")?.to_owned();
            if rows.iter().any(|r| r["key"] != key) {
                return Err("一次只允许一个岗位".into());
            }
            if run(app, "message_jobs", payload)?.as_u64() == Some(1) {
                scan.synced.insert(key);
            }
        }
        let _ = scan.sender.send(None);
        return Ok(json!(true));
    }
    let count = scan.synced.len();
    let existing = p["unchanged"].as_u64().unwrap_or(0);
    let db = Connection::open(&app.path)?;
    let _ = connector::log(
        &db,
        "info",
        "私信增量同步",
        &format!(
            "候选岗位 {}，跳过未变化 {existing}，同步 {count}",
            scan.targets.as_array().unwrap().len()
        ),
    );
    let attempted = p["attempted"].as_u64().unwrap_or_default() as usize;
    let result = if p["blocked"] == true {
        Err(format!(
            "同步中断，已保存 {count} 个会话，请检查专窗和登录状态"
        ))
    } else {
        Ok(json!({"count":count,"unchanged":existing,"unread":p["unreadCount"].as_u64().unwrap_or(0),"skipped":attempted.saturating_sub(count)}))
    };
    let _ = scan.sender.send(Some(result));
    Ok(json!(true))
}

#[test]
fn incremental_targets_include_uncontacted_and_require_saved_messages() {
    let dir = tempfile::tempdir().unwrap();
    let app = App {
        path: dir.path().join("test.db"),
        key: String::new(),
    };
    let db = Connection::open(&app.path).unwrap();
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    run(&app, "jobs", json!([{"key":"j","title":"Dev","boss":"b"}])).unwrap();
    let targets = sync_targets(&db).unwrap();
    assert_eq!(targets[0]["key"], "j");
    assert!(targets[0]["saved"].is_null());
    run(
        &app,
        "message_jobs",
        json!({"jobs":[{"key":"j","boss":"b","activity":"contact",
        "chat":{"last":"boss","messages":[{"sender":"boss","text":" hello "}]}}]}),
    )
    .unwrap();
    let synced = sync_targets(&db).unwrap();
    assert_eq!(synced[0]["saved"]["hash"], "a430d84680aabd0b");
    assert_eq!(synced[0]["saved"]["side"], "boss");
    db.execute("UPDATE chat_sync_state SET unread=1",[]).unwrap();
    assert_eq!(list(&db).unwrap()[0]["replyState"],"未读");
    assert!(sync_targets(&db).unwrap()[0]["saved"].is_null());
    run(&app,"message_jobs",json!({"jobs":[{"key":"j","boss":"b","activity":"contact",
       "chat":{"last":"boss","messages":[{"sender":"boss","text":"hello😊","legacy":"hello"}]}}]})).unwrap();
    assert_eq!(list(&db).unwrap()[0]["replyState"],"待回复");
    assert_eq!(list(&db).unwrap()[0]["preview"],"hello😊");
    assert_eq!(db.query_row("SELECT count(*) FROM conversation_messages",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    assert_eq!(
        db.query_row("SELECT contacted FROM jobs WHERE job_key='j'", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

// Stage list entries independently of jobs. Promote only when the position is verified.
fn save_thread(db:&Connection,t:&V)->Result<Option<String>,Box<dyn std::error::Error>> {
    let field=|k:&str| t[k].as_str().unwrap_or("").trim();
    let reference=field("ref");
    let name=field("name");
    let title=field("title");
    let company=field("company");
    let boss=field("boss");
    let key=field("jobKey");
    if reference.is_empty() || reference.len()>4096 || name.is_empty() {return Err("会话信息无效".into())}
    let unread=t["unread"]==true;
    let chat=&t["chat"];
    let side=chat["last"].as_str().unwrap_or("");
    let status=if unread {"未读"} else if side=="boss" {"待回复"} else if side=="me" {
        if chat["read"]==true {"已读"} else {"未读"}
    } else {""};
    let avatar_key=format!("thread:{reference}");
    if let Some(url)=logos::source(field("avatar")) {
        db.execute("INSERT INTO recruiter_avatars(recruiter_key,source) VALUES(?,?)
          ON CONFLICT(recruiter_key) DO UPDATE SET source=excluded.source,image=NULL WHERE source<>excluded.source",
          params![avatar_key,url.as_str()])?;
    }
    let avatar:Option<i64>=db.query_row("SELECT max(id) FROM recruiter_avatars WHERE recruiter_key=?",[&avatar_key],|r|r.get(0))?;
    let meta=json!({"company":company,"title":title,"recruiter":name,"role":field("role"),
        "incomingUnread":unread,"replyState":status,"avatarId":avatar,"preview":field("preview"),
        "at":chat["at"].as_i64().unwrap_or(0)/1000,"progress":match chat["intent"].as_str(){
            Some("invite")=>"可继续沟通",Some("decline")=>"疑似拒绝",_=>"已沟通"}});
    let id:i64=db.query_row("INSERT INTO pending_threads(ref,meta) VALUES(?,?)
        ON CONFLICT(ref) DO UPDATE SET meta=excluded.meta RETURNING id",params![reference,meta.to_string()],|r|r.get(0))?;
    if unread {return Ok(None)}
    let Some(messages)=chat["messages"].as_array().filter(|v|!v.is_empty()) else {return Ok(None)};
    for m in messages.iter().take(50) {
        if !matches!(m["sender"].as_str(),Some("boss"|"me")) || !m["text"].is_string(){continue}
        let identity=m["key"].as_str().filter(|k|!k.is_empty()).map(|k|format!("id:{k}"))
          .unwrap_or_else(||json!([m["sender"],m["at"],m["text"]]).to_string());
        db.execute("INSERT INTO pending_messages(thread_id,identity,message) VALUES(?,?,?)
          ON CONFLICT(thread_id,identity) DO UPDATE SET message=excluded.message",params![id,identity,m.to_string()])?;
    }
    let valid=!key.is_empty() && key.len()<=128 && key.bytes().all(|c|c.is_ascii_alphanumeric()||b"_-".contains(&c));
    if valid && !title.is_empty() && !company.is_empty() {
        db.execute("INSERT OR IGNORE INTO jobs(job_key,url,title,company,recruiter_key)
          VALUES(?,?,?,?,nullif(?,''))",params![key,format!("https://www.zhipin.com/job_detail/{key}.html"),title,company,boss])?;
    }
    let mut q=db.prepare("SELECT j.id,j.job_key,coalesce(j.recruiter_key,'') FROM jobs j
      LEFT JOIN recruiter_profiles r ON r.job_id=j.id WHERE j.platform='boss'
      AND (?1='' OR j.recruiter_key IS NULL OR j.recruiter_key=?1)
      AND ((?2<>'' AND j.job_key=?2 AND ((?1<>'' AND j.recruiter_key=?1)
        OR (j.company=?3 AND j.title=?4 AND (r.display_name IS NULL OR r.display_name=?5))))
      OR (?2='' AND j.company=?3 AND j.title=?4 AND r.display_name=?5 AND ?4<>'' AND ?3<>'')) LIMIT 2")?;
    let hits=q.query_map(params![boss,key,company,title,name],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    if let [(job,job_key,recruiter_key)]=hits.as_slice() {
        recruiter::save(db,*job,&json!({"recruiterName":name,"recruiterRole":field("role")}))?;
        if !recruiter_key.is_empty(){logos::register_avatar(db,job_key,recruiter_key,field("avatar"))?;}
        db.execute("UPDATE jobs SET contacted=1,first_seen=coalesce(first_seen,CURRENT_TIMESTAMP) WHERE id=?",[job])?;
        db.execute("UPDATE delivery_queue SET state='cancelled',authorized_until=0 WHERE job_id=? AND state='queued'",[job])?;
        let all=inbox::records(db.prepare("SELECT message FROM pending_messages WHERE thread_id=? ORDER BY id")?,[id])?;
        for chunk in all.as_array().unwrap().chunks(50) {
            let mut payload=chat.clone();
            payload["messages"]=json!(chunk);
            observe(db,job_key,&payload)?;
        }
        db.execute("INSERT OR REPLACE INTO chat_sync_state(job_id,unread) VALUES(?,0)",[job])?;
        db.execute("DELETE FROM pending_threads WHERE id=?",[id])?;
        return Ok(Some(job_key.clone()))
    }
    Ok(Some(avatar_key))
}

#[test]
fn pending_promotes_with_history() {
    let db=Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    let mut t=json!({"ref":"a","company":"C","name":"N","unread":true});
    save_thread(&db,&t).unwrap();
    assert_eq!(list(&db).unwrap()[0]["incomingUnread"],true);
    t["unread"]=json!(false);
    t["chat"]=json!({"last":"me","messages":[{"sender":"me","text":"Hi"}]});
    save_thread(&db,&t).unwrap();
    let id=list(&db).unwrap()[0]["id"].clone();
    assert_eq!(history(&db,&json!({"id":id})).unwrap()["messages"][0]["text"],"Hi");
    t["jobKey"]=json!("demo");
    t["title"]=json!("Dev");
    t["chat"]=json!({"last":"boss","messages":[{"sender":"boss","text":"😊"}]});
    save_thread(&db,&t).unwrap();
    let rows=list(&db).unwrap();
    assert_eq!(rows.as_array().unwrap().len(),1);
    assert_eq!(history(&db,&json!({"id":rows[0]["id"]})).unwrap()["messages"].as_array().unwrap().len(),2);
}
