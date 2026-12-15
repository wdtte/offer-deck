use super::*;

// Preserve the old identity for the first copy and distinguish equal bubbles in one panel.
fn occurrence(m:&V)->Option<u64> {
    m["occurrence"].as_u64().filter(|n| (2..=10000).contains(n))
}

// A snapshot can prepend older bubbles or overlap a previously stored window.
// Preserve stable row ids (including reactions) and move only observed messages.
fn merge_order(db: &Connection, owner: i64, incoming: &[i64]) -> rusqlite::Result<()> {
    if incoming.is_empty() { return Ok(()); }
    let sql = if owner < 0 {
        "SELECT -m.id,o.position FROM pending_messages m LEFT JOIN chat_display_order o ON o.message_id=-m.id
         WHERE m.thread_id=? ORDER BY o.position IS NULL,o.position,m.id"
    } else {
        "SELECT m.id,o.position FROM conversation_messages m LEFT JOIN chat_display_order o ON o.message_id=m.id
         WHERE m.job_id=? ORDER BY o.position IS NULL,o.position,m.sent_ms,m.id"
    };
    let mut stmt = db.prepare_cached(sql)?;
    let rows = stmt.query_map([owner.abs()], |r| Ok((r.get::<_,i64>(0)?,r.get::<_,Option<i64>>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut seen = std::collections::HashSet::new();
    let window: Vec<_> = incoming.iter().copied().filter(|id| seen.insert(*id)).collect();
    let ordered = rows.iter().any(|(_,pos)| pos.is_some());
    let old: Vec<_> = rows.iter()
        .filter(|(id,pos)| !ordered || pos.is_some() || !seen.contains(id))
        .map(|r| r.0).collect();
    // Prefer the first bubble in page order as the anchor when repairing a
    // legacy database whose first visible rows may actually be the tail.
    let anchor = window.iter().find_map(|id| old.iter().position(|v| v == id))
        .unwrap_or(old.len());
    let mut merged = Vec::with_capacity(rows.len());
    merged.extend(old[..anchor].iter().copied().filter(|id| !seen.contains(id)));
    merged.extend_from_slice(&window);
    merged.extend(old[anchor..].iter().copied().filter(|id| !seen.contains(id)));
    if merged == old && rows.iter().all(|r|r.1.is_some()) { return Ok(()); }
    let mut upsert=db.prepare_cached("INSERT INTO chat_display_order(message_id,position) VALUES(?,?)
        ON CONFLICT(message_id) DO UPDATE SET position=excluded.position WHERE position<>excluded.position")?;
    for (index,id) in merged.iter().enumerate() {
        upsert.execute(params![id,index as i64])?;
    }
    Ok(())
}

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
        let mut order=Vec::new();
        let mut owner=0;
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
                None => match occurrence(m) {
                    Some(n)=>format!("repeat:{n}:{sender}:{sent}:{body}"),
                    None=>format!("{sender}:{sent}:{body}"),
                },
            };
            let legacy = m["legacy"].as_str().filter(|s| !s.is_empty() && *s != body);
            if let Some(old) = legacy {
                if !identity.starts_with("id:") && occurrence(m).is_none() {
                    db.execute("UPDATE conversation_messages SET body=?1,message_key=?2
                      WHERE job_id=(SELECT id FROM jobs WHERE job_key=?3 AND platform='boss')
                      AND message_key=?4 AND sender=?5 AND sent_ms=?6 AND body=?7
                      AND NOT EXISTS(SELECT 1 FROM conversation_messages m WHERE m.job_id=conversation_messages.job_id AND m.message_key=?2)",
                      params![body,identity,key,format!("{sender}:{sent}:{old}"),sender,sent,old])?;
                }
            }
            added += insert.execute(params![key, identity, sender, sent, body, legacy])?;
            let mut find=db.prepare_cached("SELECT m.job_id,m.id FROM conversation_messages m JOIN jobs j ON j.id=m.job_id
                WHERE j.platform='boss' AND j.job_key=? AND m.message_key=?")?;
            if let Some(row)=find.query(params![key,identity])?.next()? {
                owner=row.get(0)?;
                order.push(row.get(1)?);
            };
        }
        merge_order(db,owner,&order)?;
    }
    Ok(added)
}

// Both the contact signal and the worker result can arrive first.
pub fn reconcile(db: &Connection, key: Option<&str>) -> rusqlite::Result<usize> {
    let mut stmt = db.prepare(
        "UPDATE delivery_queue SET state='sent',finished_at=coalesce(finished_at,CURRENT_TIMESTAMP),
         result_detail='平台已沟通，投递执行成功'
         WHERE state='review' AND account_key='local' AND EXISTS (
           SELECT 1 FROM jobs j WHERE j.id=delivery_queue.job_id AND j.platform='boss'
             AND j.contacted=1 AND j.recruiter_key=delivery_queue.recruiter_key
             AND (?1 IS NULL OR j.job_key=?1)
         ) RETURNING id",
    )?;
    let ids = stmt.query_map([key], |r| r.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in &ids {
        db.execute("UPDATE batch_tasks SET stages='会话 已沟通' WHERE task=?", [id])?;
    }
    Ok(ids.len())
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
    assert_eq!(detail()["status"], "review");
    call("jobs", json!([{"key":"job","contacted":true}]));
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
    // A time matched by recruiter name can belong to an unbound thread with
    // a different job title. Use it for ordering, never as the sole evidence.
    let mut data=inbox::records(db.prepare("SELECT json_object('id',j.id,'title',j.title,'company',j.company,
       'recruiter',r.display_name,'role',r.role,'progress',coalesce(c.progress,'已沟通'),'at',max(coalesce(c.last_ms,0),coalesce(lt.at_ms,0))/1000,
       'dateOnly',json(iif(lt.date_only=1 AND lt.at_ms>coalesce(c.last_ms,0),'true','false')),
       'incomingUnread',json(iif(s.unread=1,'true','false')),'replyState',CASE WHEN s.unread=1 THEN '未读' WHEN c.last_side='boss' THEN '待回复'
          WHEN c.seen=1 THEN '已读' WHEN c.last_side='me' THEN '未读' END,
       'avatarId',(SELECT id FROM recruiter_avatars WHERE recruiter_key=j.recruiter_key),
       'preview',coalesce(CASE WHEN v.unread=1 OR v.at_ms>=coalesce(c.last_ms,0) THEN nullif(v.preview,'') END,(SELECT substr(m.body,1,90) FROM conversation_messages m WHERE m.job_id=j.id
          AND m.sent_ms>=c.last_ms AND m.sender=c.last_side ORDER BY (SELECT position FROM chat_display_order WHERE message_id=m.id) DESC,m.sent_ms DESC,m.id DESC LIMIT 1),v.preview))
       FROM jobs j LEFT JOIN chat_list_previews v ON v.job_id=j.id LEFT JOIN chat_summary c ON c.job_id=j.id LEFT JOIN chat_sync_state s ON s.job_id=j.id LEFT JOIN chat_list_times lt ON lt.job_id=j.id
       LEFT JOIN recruiter_profiles r ON r.job_id=j.id
       WHERE trim(v.preview)<>'' OR s.unread=1 OR c.last_ms>0
          OR (lt.at_ms>0 AND EXISTS(SELECT 1 FROM chat_refs cr WHERE cr.job_id=j.id))
          OR EXISTS(SELECT 1 FROM conversation_messages msg WHERE msg.job_id=j.id) ORDER BY c.last_ms DESC,j.first_seen DESC,j.id DESC")?,[])?;
    let mut q=db.prepare("SELECT id,meta FROM pending_threads WHERE meta->>'incomingUnread'=1
        OR meta->>'at'>0 OR trim(meta->>'preview')<>''
        OR EXISTS(SELECT 1 FROM pending_messages m WHERE m.thread_id=pending_threads.id AND trim(m.message->>'text')<>'')
        ORDER BY id DESC")?;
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
          'sender',message->>'sender','at',coalesce(message->>'at',0)/1000) FROM pending_messages LEFT JOIN chat_display_order o ON o.message_id=-pending_messages.id
          WHERE thread_id=? AND (?=0 OR message->>'sender'='boss') ORDER BY o.position IS NULL DESC,o.position DESC,id DESC LIMIT ?")?,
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
       FROM conversation_messages LEFT JOIN chat_display_order o ON o.message_id=conversation_messages.id WHERE job_id=?1 AND (?2=0 OR sender='boss')
       ORDER BY o.position IS NULL DESC,o.position DESC,sent_ms DESC,id DESC LIMIT ?3",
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
    db.execute_batch("CREATE TRIGGER fail_sync BEFORE INSERT ON conversation_messages BEGIN SELECT RAISE(ABORT,'rollback'); END;").unwrap();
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

#[derive(Default)]
struct SyncProgress {
    seen: u64,
    processed: u64,
    total: u64,
}

impl SyncProgress {
    fn update(&mut self, report: &V) {
        let count = |name: &str| report[name].as_u64().unwrap_or(0);
        self.seen = self.seen.max(count("seenRows")).max(count("listed"));
        self.total = self.total.max(count("expected")).max(count("listed"));
        if self.total > 0 {
            self.total = self.total.max(self.seen);
        }
        self.processed = self.processed.max(count("processed")).min(self.seen);
    }
}

pub fn syncing() -> bool {
    SCAN.lock().unwrap().as_ref().is_some_and(|scan| scan.claimed)
}

pub fn progress() -> V {
    let pending = SCAN.lock().unwrap();
    let Some(scan) = pending.as_ref() else { return V::Null };
    let status = &scan.progress;
    json!({"seen":status.seen,"processed":status.processed.max(scan.synced.len() as u64).min(status.seen),
           "total":status.total})
}

struct Scan {
    deep: bool,
    progress: SyncProgress,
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
        AND m.sent_ms>=c.last_ms AND m.sender=c.last_side ORDER BY (SELECT position FROM chat_display_order WHERE message_id=m.id) DESC,m.sent_ms DESC,m.id DESC LIMIT 1)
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
    wait_for_scan(begin_scan(app,p["deep"]==true)?)
}

type ScanReceiver = std::sync::mpsc::Receiver<Option<Result<V, String>>>;

fn begin_scan(app: &App, deep: bool) -> Result<ScanReceiver, Box<dyn std::error::Error>> {
    let db = Connection::open(&app.path)?;
    let mut targets = sync_targets(&db)?;
    let mut pending_refs=db.prepare("SELECT ref,coalesce(meta->>'incomingUnread',0)=0 AND trim(meta->>'preview')<>''
        AND NOT EXISTS(SELECT 1 FROM pending_messages WHERE thread_id=t.id) FROM pending_threads t")?;
    for item in pending_refs.query_map([],|r|Ok(json!({"pendingRef":r.get::<_,String>(0)?,
        "missingBody":r.get::<_,Option<bool>>(1)?.unwrap_or(false)})))? {
        targets.as_array_mut().unwrap().push(item?);
    }
    let (sender, receiver) = std::sync::mpsc::channel();
    {
        let mut pending = SCAN.lock().unwrap();
        if pending.is_some() {
            return Err("消息采集正在进行".into());
        }
        *pending = Some(Scan {
            deep,
            progress: SyncProgress::default(),
            targets,
            ticket: uuid::Uuid::new_v4().to_string(),
            claimed: false,
            synced: Default::default(),
            sender,
        });
    }
    *DETAIL_WAKE.0.lock().unwrap() = true;
    DETAIL_WAKE.1.notify_one();
    Ok(receiver)
}

// Use the manual scan's ticket, persistence, progress and idle timeout for startup too.
pub fn startup(app: &App) -> ResultV {
    let receiver = begin_scan(app,false)?;
    let task = claim(true,false).ok_or("启动同步任务已被领取")?;
    std::thread::spawn(move || {
        let result = wait_for_scan(receiver).ok();
        DISCOVERY.lock().unwrap().finish_startup(result.as_ref());
    });
    Ok(task)
}

fn wait_for_scan(receiver: ScanReceiver) -> ResultV {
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

pub fn claim(batch: bool, capable: bool) -> Option<V> {
    let mut pending = SCAN.lock().unwrap();
    let scan = pending.as_mut()?;
    if scan.claimed || !batch {
        return None;
    }
    if scan.deep && !capable {
        let _=scan.sender.send(Some(Err("请升级扩展并刷新 BOSS 私信页".into())));
        return None;
    }
    scan.claimed = true;
    Some(json!({"deep":scan.deep,"allThreads":true,"messageTicket":scan.ticket,"targets":scan.targets}))
}

fn list_ms(time: &V) -> i64 {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default().as_millis() as i64;
    time["at"].as_i64().filter(|ms| (1_000_000_000_000..=now+5000).contains(ms)).unwrap_or(0)
}

fn save_time(db: &Connection, job: i64, time: &V) -> rusqlite::Result<()> {
    let ms = list_ms(time);
    if ms > 0 {
        db.execute("INSERT INTO chat_list_times(job_id,at_ms,date_only) VALUES(?,?,?)
            ON CONFLICT(job_id) DO UPDATE SET at_ms=excluded.at_ms,date_only=excluded.date_only
            WHERE excluded.at_ms>at_ms OR (excluded.at_ms=at_ms AND excluded.date_only<date_only)",
            params![job,ms,time["dateOnly"]==true])?;
    }
    Ok(())
}

pub fn deep_report(db:&Connection)->ResultV {
    inbox::records(db.prepare("SELECT json_object('name',name,'reason',reason)
        FROM deep_chat_checks ORDER BY reason='',reason,name")?,[])
}

fn stored_messages(db:&Connection,reference:&str,tail:&str)->rusqlite::Result<(i64,bool)> {
    let canonical=corrected_ref(reference).map(|v|v.0).unwrap_or_else(||reference.to_owned());
    db.query_row("SELECT count(*),coalesce(max(body=?2),0) FROM (
        SELECT body FROM conversation_messages WHERE job_id=(SELECT job_id FROM chat_refs WHERE ref=?1)
        UNION ALL SELECT message->>'text' FROM pending_messages WHERE thread_id=(SELECT id FROM pending_threads WHERE ref=?1))",
        params![canonical,tail],|r|Ok((r.get(0)?,r.get(1)?)))
}

fn index_deep(db:&Connection,ticket:&str,rows:&[V])->ResultV {
    let tx=db.unchecked_transaction()?;
    let (mut resume,mut refresh)=(Vec::new(),Vec::new());
    for row in rows {
        let t=&row["chatRow"];
        let reference=t["ref"].as_str().ok_or("缺少会话标识")?;
        let name=format!("{} {}",t["name"].as_str().unwrap_or(""),t["company"].as_str().unwrap_or(""));
        let preview=t["preview"].as_str().unwrap_or("");
        let stamp=json!([preview_hash(preview),t["listTime"],t["boss"],t["jobKey"],name]).to_string();
        let saved:i64=tx.query_row("SELECT coalesce(max(messages),0) FROM deep_chat_checks
            WHERE ref=? AND stamp=? AND reason=''",params![reference,stamp],|r|r.get(0))?;
        let reuse=saved>0 && t["unread"]==false && !preview.is_empty() && list_ms(&t["listTime"])>0
            && matches!(stored_messages(&tx,reference,preview)?,(n,true) if n>=saved);
        if reuse {resume.push(reference)} else {refresh.push(reference)}
        tx.execute("INSERT INTO deep_chat_checks(ref,name,stamp,reason,ticket,messages) VALUES(?,?,?,?,?,?)
            ON CONFLICT(ref) DO UPDATE SET name=excluded.name,stamp=excluded.stamp,ticket=excluded.ticket,
              reason=CASE WHEN deep_chat_checks.ticket=excluded.ticket AND deep_chat_checks.stamp=excluded.stamp
                AND ?7 THEN deep_chat_checks.reason ELSE excluded.reason END,messages=excluded.messages",
            params![reference,name,stamp,if reuse {""} else {"待补采"},ticket,saved,t["unread"]==false])?;
    }
    tx.commit()?;
    Ok(json!({"resume":resume,"refresh":refresh}))
}

fn audit_deep(db:&Connection,ticket:&str,a:&V)->ResultV {
    let reference=a["ref"].as_str().ok_or("缺少会话标识")?;
    let n=a["length"].as_i64().unwrap_or(0);
    let tail=a["tail"].as_str().unwrap_or("");
    let preview=a["preview"].as_str().unwrap_or("");
    let (count,found)=stored_messages(db,reference,tail)?;
    let reason=if n<=0 {"未取得正文或身份未确认"}
        else if count<n || !found {"本地正文校验失败"}
        else if preview.trim().is_empty() || preview_hash(preview)!=preview_hash(tail) {"末条摘要未匹配"}
        else if a["complete"]!=true {"历史起点或连续性未确认"}
        else {""};
    if db.execute("UPDATE deep_chat_checks SET reason=?,messages=? WHERE ref=? AND ticket=?",
        params![reason,n,reference,ticket])?!=1 {return Err("会话不在本轮清单".into())}
    Ok(json!({"verified":reason.is_empty()}))
}

pub fn finish(app: &App, p: &V) -> ResultV {
    let mut pending = SCAN.lock().unwrap();
    let scan = pending
        .as_mut()
        .filter(|s| s.claimed && p["ticket"] == s.ticket)
        .ok_or("同步任务已失效")?;
    if p["partial"] == true {
        scan.progress.update(p);
        if let Some(count)=p["listed"].as_u64() {
            let db=Connection::open(&app.path)?;
            let _=connector::event(&db,"桌面端","私信","列表已保存",false,&format!("已识别 {count} 个会话，开始同步已读正文"));
        }
        if scan.deep && p["audit"].is_object() {
            let result=audit_deep(&Connection::open(&app.path)?,&scan.ticket,&p["audit"])?;
            let _=scan.sender.send(None);
            return Ok(result);
        }
        if let Some(position)=p.get("position") {
            let db=Connection::open(&app.path)?;
            db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")?;
            let tx=db.unchecked_transaction()?;
            let linked=reverse_position(&tx,position)?;
            let _=connector::event(&tx,"桌面端","会话岗位",if linked {"反向同步"} else {"关联未确认"},!linked,
                if linked {"已核对岗位信息并合并会话"} else {"岗位信息不足或身份不一致，保留会话"});
            tx.commit()?;
            let _=scan.sender.send(None);
            return Ok(json!({"linked":linked}));
        }
        if let Some(rows) = p["snapshots"].as_array() {
            if rows.len()>50 {return Err("会话列表批次过大".into())}
            run(app, "jobs", json!(rows.iter().filter_map(|row| row.get("chatRow"))
                .map(|t|json!({"chatRow":t})).collect::<Vec<_>>()))?;
            if scan.deep {
                let result=index_deep(&Connection::open(&app.path)?,&scan.ticket,rows)?;
                let _=scan.sender.send(None);
                return Ok(result);
            }
        }
        if let Some(thread)=p.get("thread") {
            let db=Connection::open(&app.path)?;
            db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")?;
            let tx=db.unchecked_transaction()?;
            let saved=save_thread(&tx,thread)?;
            let pending:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM pending_threads WHERE ref=? AND meta->>'incomingUnread'=0)",
                [thread["ref"].as_str()],|r|r.get(0))?;
            tx.commit()?;
            if let Some(identity)=saved { scan.synced.insert(identity); }
            if p["checkPosition"]==true {
                let _=scan.sender.send(None);
                return Ok(json!({"needsPosition":pending}));
            }
        }
        if let Some(flags) = p["unread"].as_array() {
            let db = Connection::open(&app.path)?;
            let tx = db.unchecked_transaction()?;
            for stamp in p["times"].as_array().into_iter().flatten() {
                let (Some(key),Some(boss))=(stamp["key"].as_str(),stamp["boss"].as_str()) else {continue};
                if scan.targets.as_array().unwrap().iter().any(|t| t["key"]==key && t["boss"]==boss) {
                    let job:Option<i64>=tx.query_row("SELECT max(id) FROM jobs WHERE platform='boss' AND job_key=? AND recruiter_key=?",
                        params![key,boss],|r|r.get(0))?;
                    if let Some(id)=job { save_time(&tx,id,stamp)?; }
                }
            }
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
    let seen = p["seenRows"].as_u64().unwrap_or_default();
    let existing = p["unchanged"].as_u64().unwrap_or(0);
    let db = Connection::open(&app.path)?;
    let failed=p["blocked"]==true;
    if scan.deep && !failed {
        db.execute("UPDATE deep_chat_checks SET reason='本轮列表未出现' WHERE ticket<>?",[&scan.ticket])?;
    }
    let reason=match p["stop"].as_str() {
        Some("snapshot")=>"列表批次保存失败",
        Some("channel")=>"私信页未响应，请刷新页面并重试",
        Some("window")=>"私信专窗已关闭或页面已切换",
        Some("blocked")=>"页面需要登录、验证或访问受限",
        Some("scroll")=>"列表滚动停滞",
        Some("loading")=>"列表加载超时",
        Some("missing")=>"未能识别会话列表",
        Some("short")=>"未达到页面标注的会话总数",
        Some("end")=>"已到列表末尾",
        Some("stable")=>"列表探底后无新增，平台总数未知",
        _ if failed=>"专窗、连接或验证中断",
        _=>"本轮扫描结束",
    };
    let unread=p["unreadCount"].as_u64().unwrap_or(0);
    let missing = seen.saturating_sub(unread + count as u64 + existing);
    let absent=p["absent"].as_u64().unwrap_or_default();
    let incomplete=missing>0 || absent>0;
    let label = if failed {"同步中止"} else if missing>0 {"正文未齐"} else if absent>0 {"待补会话未出现"} else {"扫描结束"};
    let detail=format!("{reason}，列表识别 {seen}，同步正文 {count}，未读 {unread}，跳过未变化 {existing}，未取得正文 {missing}，待补未出现 {absent}");
    let _=connector::event(&db,"桌面端","私信",label,failed || incomplete,&detail);
    let n=|k:&str| p[k].as_u64().unwrap_or_default();
    let diagnostics=if p["elapsed"].is_u64() {
        format!("，单屏最多 {} 行，滚动区高度 {}，可视高度 {}，回滚复查 {} 次，耗时 {} ms",
            n("maxRows"),n("scrollHeight"),n("viewport"),n("probes"),n("elapsed"))
    } else {String::new()};
    let expected=if n("expected")>0 {format!("，页面标注 {} 个会话",n("expected"))} else {String::new()};
    let _=connector::log(&db,if failed || incomplete {"warning"} else {"info"},
        if scan.deep {"私信深度同步"} else {"私信同步汇总"},&format!("{label} · {detail}{expected}{diagnostics}"));
    let attempted = p["attempted"].as_u64().unwrap_or_default() as usize;
    let result = if failed {
        Err(format!(
            "{reason}，已识别 {seen} 个会话，已同步 {count} 个会话的正文"
        ))
    } else {
        Ok(json!({"seenRows":seen,"totalUnknown":p["stop"]=="stable","count":count,"unchanged":existing,"unread":p["unreadCount"].as_u64().unwrap_or(0),"absent":absent,"skipped":missing.max(attempted.saturating_sub(count) as u64)}))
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
        db.query_row("SELECT contacted IS NULL FROM jobs WHERE job_key='j'", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

// 0.3.20 sometimes used the entire name box as the company and the company as the role.
fn corrected_ref(reference: &str) -> Option<(String, String, String)> {
    let [name, combined, company, avatar] = serde_json::from_str::<[String; 4]>(reference).ok()?;
    if name.is_empty() || company.is_empty() { return None; }
    let role = combined.strip_prefix(&name)?.trim_start().strip_prefix(&company)?.trim();
    if role.is_empty() { return None; }
    Some((json!([name,company,role,avatar]).to_string(),company,role.to_owned()))
}

pub fn repair_thread_refs(db: &Connection) -> rusqlite::Result<()> {
    let mut stmt = db.prepare("SELECT id,ref,meta FROM pending_threads WHERE ref LIKE '[%'")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_,i64>(0)?, r.get::<_,String>(1)?, r.get::<_,String>(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (id, reference, raw) in rows {
        let Some((canonical, company, role)) = corrected_ref(&reference) else {continue};
        let mut meta:V = serde_json::from_str(&raw).unwrap_or_default();
        let other:Option<i64> = db.query_row("SELECT max(id) FROM pending_threads WHERE ref=?", [&canonical], |r| r.get(0))?;
        meta["company"]=json!(company);
        meta["role"]=json!(role);
        if let Some(target) = other {
            let saved:String = db.query_row("SELECT meta FROM pending_threads WHERE id=?", [target], |r|r.get(0))?;
            let mut good:V=serde_json::from_str(&saved).unwrap_or_default();
            if ["boss","jobKey","title"].iter().any(|k| {
                let a=meta[*k].as_str().unwrap_or("");
                let b=good[*k].as_str().unwrap_or("");
                !a.is_empty() && !b.is_empty() && a!=b
            }) {continue}
            if meta["at"].as_i64()>good["at"].as_i64() {
                std::mem::swap(&mut good,&mut meta);
            }
            for k in ["boss","jobKey","title","avatarId","preview","listTime","replyState"] {
                if good[k].is_null() || good[k]=="" {good[k]=meta[k].clone();}
            }
            db.execute("UPDATE pending_threads SET meta=? WHERE id=?",params![good.to_string(),target])?;
            db.execute("INSERT OR IGNORE INTO pending_messages(thread_id,identity,message)
                SELECT ?,identity,message FROM pending_messages LEFT JOIN chat_display_order o ON o.message_id=-pending_messages.id WHERE thread_id=? ORDER BY o.position IS NULL,o.position,id",params![target,id])?;
            db.execute("DELETE FROM pending_messages WHERE thread_id=?",[id])?;
            db.execute("DELETE FROM pending_threads WHERE id=?",[id])?;
        } else {
            db.execute("UPDATE pending_threads SET ref=?,meta=? WHERE id=?",params![canonical,meta.to_string(),id])?;
        }
    }
    Ok(())
}

// An already open, read conversation can have a verified list identity before a job exists.
pub fn save_open_chat(db:&Connection,thread:&V)->Result<(),Box<dyn std::error::Error>> {
    if thread["unread"]!=false || !thread["chat"]["messages"].as_array().is_some_and(|rows| (1..=50).contains(&rows.len()))
        || !matches!(thread["chat"]["last"].as_str(), Some("boss"|"me")) {return Ok(())}
    save_thread(db,thread)?;
    Ok(())
}

// A list snippet may be truncated. Keep it out of message history and receipts.
pub fn save_snapshot(db: &Connection, row: &V) -> Result<(), Box<dyn std::error::Error>> {
    let mut summary=row.clone();
    if !summary.is_object() || !summary["ref"].as_str().is_some_and(|r| !r.trim().is_empty() && r.len()<=4096)
        || !summary["name"].as_str().is_some_and(|n| !n.trim().is_empty()) {return Ok(())}
    summary["chat"]=V::Null;
    summary["title"]=V::Null;
    save_thread(db,&summary)?;
    Ok(())
}

// Stage list entries independently of jobs. Promote only when the position is verified.
fn save_thread(db:&Connection,t:&V)->Result<Option<String>,Box<dyn std::error::Error>> {
    let mut corrected;
    let t = if let Some((reference,company,role))=corrected_ref(t["ref"].as_str().unwrap_or("")) {
        corrected=t.clone();
        corrected["ref"]=json!(reference);
        corrected["company"]=json!(company);
        corrected["role"]=json!(role);
        &corrected
    } else { t };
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
    let listed=list_ms(&t["listTime"]);
    let exact=list_ms(chat);
    let mut meta=json!({"jobKey":key,"boss":boss,"listTime":t["listTime"],"company":company,"title":title,"recruiter":name,"role":field("role"),
        "incomingUnread":unread,"replyState":status,"avatarId":avatar,"preview":field("preview").chars().take(90).collect::<String>(),
        "at":listed.max(exact)/1000,"dateOnly":listed>exact && t["listTime"]["dateOnly"]==true,"progress":match chat["intent"].as_str(){
            Some("invite")=>"可继续沟通",Some("decline")=>"疑似拒绝",_=>"已沟通"}});
    if field("preview").is_empty() {
        if let Some(last)=chat["messages"].as_array().and_then(|m|m.last()) {
            meta["preview"]=json!(last["text"].as_str().unwrap_or("").chars().take(90).collect::<String>());
        }
    }
    let previous:Option<String> = db.query_row("SELECT max(meta) FROM pending_threads WHERE ref=?",[reference],|r|r.get(0))?;
    if let Some(raw)=previous {
        let old:V=serde_json::from_str(&raw)?;
        for k in ["jobKey","boss","title","company","recruiter"] {
            if meta[k]!="" && old[k].as_str().is_some_and(|v| !v.is_empty() && meta[k]!=v) {
                return Ok(None);
            }
        }
        let stale=meta["at"].as_i64()<old["at"].as_i64() && !(unread && listed==0);
        for k in ["jobKey","boss","title","company","role","avatarId","listTime","replyState","preview"] {
            if (meta[k].is_null() || meta[k]=="") && !old[k].is_null() {meta[k]=old[k].clone();}
        }
        if meta["at"]==0 && old["at"].as_i64().unwrap_or(0)>0 {
            meta["at"]=old["at"].clone();
            meta["dateOnly"]=old["dateOnly"].clone();
        }
        if stale {
            for k in ["at","dateOnly","listTime","preview","incomingUnread","replyState"] {meta[k]=old[k].clone();}
        } else if !unread && side.is_empty() && old["incomingUnread"]==true {
            meta["replyState"]=json!("");
        }
    }
    let id:i64=db.query_row("INSERT INTO pending_threads(ref,meta) VALUES(?,?)
        ON CONFLICT(ref) DO UPDATE SET meta=excluded.meta RETURNING id",params![reference,meta.to_string()],|r|r.get(0))?;
    let messages=if unread {&[][..]} else {chat["messages"].as_array().map(Vec::as_slice).unwrap_or_default()};
    let mut order=Vec::new();
    for m in messages.iter().take(50) {
        if !matches!(m["sender"].as_str(),Some("boss"|"me")) || !m["text"].as_str().is_some_and(|v|!v.trim().is_empty() && v.chars().count()<=2000){continue}
        let identity=if let Some(key)=m["key"].as_str().filter(|k|!k.is_empty() && k.len()<=128) {
            format!("id:{key}")
        } else if let Some(n)=occurrence(m) {
            json!([m["sender"],m["at"],m["text"],n]).to_string()
        } else {
            let identity=json!([m["sender"],m["at"],m["text"]]).to_string();
            if let Some(old)=m["legacy"].as_str().filter(|v| !v.is_empty() && m["text"]!=*v) {
                db.execute("UPDATE pending_messages SET identity=?1,message=?2
                  WHERE thread_id=?3 AND identity=?4 AND NOT EXISTS(
                    SELECT 1 FROM pending_messages WHERE thread_id=?3 AND identity=?1)",
                  params![identity,m.to_string(),id,json!([m["sender"],m["at"],old]).to_string()])?;
            }
            identity
        };
        let row:i64=db.query_row("INSERT INTO pending_messages(thread_id,identity,message) VALUES(?,?,?)
          ON CONFLICT(thread_id,identity) DO UPDATE SET message=excluded.message RETURNING id",
          params![id,identity,m.to_string()],|r|r.get(0))?;
        order.push(-row);
    }
    merge_order(db,-id,&order)?;
    bind_thread(db,id,reference,&meta)?;
    Ok((!messages.is_empty()).then_some(avatar_key))
}

// Card metadata is optional. Older clients can still report contact by key alone.
pub fn import_card(db: &Connection, key: &str, card: &V) -> Result<bool, Box<dyn std::error::Error>> {
    let text = |k: &str| card[k].as_str().unwrap_or("").trim();
    let (title, company, boss, name) = (text("title"), text("company"), text("boss"), text("recruiterName"));
    if key.len() > 128 || boss.len() > 128 { return Ok(false); }
    if !title.is_empty() && (!company.is_empty() || !boss.is_empty()) {
        db.execute("INSERT OR IGNORE INTO jobs(job_key,url,title,company,recruiter_key,salary,location)
            VALUES(?,?,?,?,nullif(?,''),nullif(?,''),nullif(?,''))",
            params![key,format!("https://www.zhipin.com/job_detail/{key}.html"),title,company,boss,text("salary"),text("location")])?;
    }
    let job: Option<i64> = db.query_row("SELECT max(id) FROM jobs WHERE platform='boss' AND job_key=?
        AND (?='' OR recruiter_key IS NULL OR recruiter_key=?)",params![key,boss,boss],|r|r.get(0))?;
    let Some(id) = job else {return Ok(false)};
    if !boss.is_empty() {
        db.execute("UPDATE jobs SET recruiter_key=? WHERE id=? AND recruiter_key IS NULL",params![boss,id])?;
    }
    if !name.is_empty() && name!=company {
        save_chat_name(db,id,name)?;
    }
    Ok(true)
}

fn save_chat_name(db:&Connection,job:i64,name:&str)->rusqlite::Result<()> {
    db.execute("INSERT INTO recruiter_profiles(job_id,display_name)
        SELECT id,?2 FROM jobs WHERE id=?1 AND company<>?2 AND ?2<>''
        ON CONFLICT(job_id) DO UPDATE SET display_name=excluded.display_name
        WHERE nullif(display_name,'') IS NULL OR display_name=(SELECT company FROM jobs WHERE id=?1)",
        params![job,name])?;
    Ok(())
}

// Only enrich a still-pending read thread. Contact and delivery signals are intentionally ignored.
fn reverse_position(db:&rusqlite::Transaction<'_>,p:&V)->Result<bool,Box<dyn std::error::Error>> {
    let reference=p["ref"].as_str().unwrap_or("");
    let Some(raw)=db.query_row("SELECT max(meta) FROM pending_threads WHERE ref=?",
        [reference],|r|r.get::<_,Option<String>>(0))? else {return Ok(false)};
    let meta:V=serde_json::from_str(&raw)?;
    let card=&p["detail"];
    let field=|k:&str|card[k].as_str().unwrap_or("").trim();
    let old=|k:&str|meta[k].as_str().unwrap_or("").trim();
    let key=field("key");
    if meta["incomingUnread"]==true || key.is_empty() || key.len()>128
        || !key.bytes().all(|c|c.is_ascii_alphanumeric()||b"_-".contains(&c))
        || field("title").is_empty() || old("title")!=field("title")
        || [("jobKey","key"),("company","company"),("boss","boss"),("recruiter","recruiterName")]
            .iter().any(|(a,b)| !old(a).is_empty() && !field(b).is_empty() && old(a)!=field(b))
        || !( (!old("company").is_empty() && old("company")==field("company"))
            || (!old("boss").is_empty() && old("boss")==field("boss"))
            || (old("jobKey")==key && old("recruiter")==field("recruiterName") && !field("company").is_empty())) {
        return Ok(false);
    }
    let boss=if field("boss").is_empty(){old("boss")}else{field("boss")};
    let company=if field("company").is_empty(){old("company")}else{field("company")};
    let conflict:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM chat_refs a JOIN jobs j ON j.id=a.job_id
        WHERE a.ref=?6 AND j.job_key<>?1) OR EXISTS(SELECT 1 FROM jobs j LEFT JOIN recruiter_profiles r ON r.job_id=j.id
        WHERE j.platform='boss' AND j.job_key=?1 AND (j.title<>?2 OR (j.company<>'' AND ?3<>'' AND j.company<>?3)
        OR (?4<>'' AND j.recruiter_key<>?4) OR (r.display_name<>'' AND r.display_name<>j.company AND r.display_name<>?5)))",
        params![key,field("title"),company,boss,old("recruiter"),reference],|r|r.get(0))?;
    if conflict || !import_card(db,key,&json!({"title":field("title"),"company":company,"boss":boss,
        "recruiterName":old("recruiter")}))? {return Ok(false)}
    db.execute("UPDATE jobs SET company=coalesce(nullif(company,''),?1),
        salary=coalesce(nullif(salary,''),nullif(?2,'')),location=coalesce(nullif(location,''),nullif(?3,'')),
        experience=coalesce(nullif(experience,''),nullif(?4,'')),description=coalesce(nullif(description,''),nullif(?5,''))
        WHERE platform='boss' AND job_key=?6",params![company,field("salary"),field("location"),field("experience"),field("description"),key])?;
    agent::salary(db,Some(key))?;
    agent::fts::flush(db)?;
    db.execute("UPDATE pending_threads SET meta=json_set(meta,'$.jobKey',?,'$.company',?,'$.boss',?) WHERE ref=?",
        params![key,company,boss,reference])?;
    bind_pending(db)?;
    Ok(db.query_row("SELECT NOT EXISTS(SELECT 1 FROM pending_threads WHERE ref=?)",[reference],|r|r.get(0))?)
}

// Reuse the exact job selected by the validated message batch.
pub fn confirm_ref(db:&Connection,reference:&str,key:&str,boss:&str)->Result<(),Box<dyn std::error::Error>> {
    let row=db.query_row("SELECT id,meta FROM pending_threads WHERE ref=?",[reference],
        |r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?)));
    let (id,raw)=match row {
        Ok(row)=>row,
        Err(rusqlite::Error::QueryReturnedNoRows)=>return Ok(()),
        Err(e)=>return Err(e.into()),
    };
    let mut meta:V=serde_json::from_str(&raw)?;
    for (field,value) in [("jobKey",key),("boss",boss)] {
        if meta[field].as_str().is_some_and(|v| !v.is_empty() && v!=value) {return Ok(())}
        meta[field]=json!(value);
    }
    bind_thread(db,id,reference,&meta)
}

// Older contact cards could use the company as the recruiter. Recover only a one-to-one
// match with actual chat history, a contacted job and no existing conversation.
fn recover_card_names(db:&Connection)->rusqlite::Result<()> {
    let mut q=db.prepare_cached("SELECT j.id,p.meta->>'recruiter'
        FROM pending_threads p JOIN jobs j ON j.platform='boss'
          AND j.company=p.meta->>'company' AND j.title=p.meta->>'title'
        LEFT JOIN recruiter_profiles r ON r.job_id=j.id
        WHERE j.contacted=1 AND j.company<>'' AND j.title<>''
          AND coalesce(p.meta->>'jobKey','')='' AND coalesce(p.meta->>'boss','')=''
          AND coalesce(p.meta->>'recruiter','') NOT IN ('',j.company)
          AND (r.display_name=j.company OR coalesce(r.display_name,'')='')
          AND EXISTS(SELECT 1 FROM pending_messages WHERE thread_id=p.id)
          AND NOT EXISTS(SELECT 1 FROM jobs other WHERE other.platform='boss'
              AND other.company=j.company AND other.title=j.title AND other.id<>j.id)
          AND NOT EXISTS(SELECT 1 FROM pending_threads other WHERE other.id<>p.id
              AND other.meta->>'company'=j.company AND other.meta->>'title'=j.title)
          AND NOT EXISTS(SELECT 1 FROM chat_refs WHERE job_id=j.id OR ref=p.ref)
          AND NOT EXISTS(SELECT 1 FROM job_conversations WHERE job_id=j.id)
          AND NOT EXISTS(SELECT 1 FROM chat_list_previews WHERE job_id=j.id)
          AND NOT EXISTS(SELECT 1 FROM jobs other JOIN recruiter_profiles known ON known.job_id=other.id
              WHERE other.recruiter_key=j.recruiter_key AND other.platform='boss'
                AND known.display_name NOT IN ('',other.company,p.meta->>'recruiter'))")?;
    let matches=q.query_map([],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (job,name) in &matches {save_chat_name(db,*job,name)?;}
    if !matches.is_empty() {
        let _=connector::event(db,"桌面端","会话岗位","补全招聘者",false,
            &format!("按已沟通岗位和唯一会话补全 {} 个招聘者姓名",matches.len()));
    }
    Ok(())
}

pub fn bind_pending(db: &Connection) -> Result<(), Box<dyn std::error::Error>> {
    recover_card_names(db)?;
    let mut stmt=db.prepare("SELECT id,ref,meta FROM pending_threads")?;
    let pending=stmt.query_map([],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (id,reference,raw) in pending {
        bind_thread(db,id,&reference,&serde_json::from_str(&raw)?)?;
    }
    Ok(())
}

// Called in the writer's transaction. Never resolve a name to the first of several jobs.
fn bind_thread(db:&Connection,id:i64,reference:&str,meta:&V)->Result<(),Box<dyn std::error::Error>> {
    let field=|k:&str|meta[k].as_str().unwrap_or("").trim();
    let at=meta["at"].as_i64().unwrap_or_default().saturating_mul(1000);
    let mut q=db.prepare_cached("SELECT j.id,j.job_key FROM jobs j
        LEFT JOIN recruiter_profiles r ON r.job_id=j.id
        WHERE j.platform='boss' AND (?1='' OR j.job_key=?1)
        AND (?2='' OR j.recruiter_key IS NULL OR j.recruiter_key=?2)
        AND (?3='' OR j.company='' OR j.company=?3) AND (?4='' OR j.title=?4)
        AND (nullif(r.display_name,'') IS NULL OR r.display_name=j.company OR r.display_name=?5)
        AND NOT EXISTS(SELECT 1 FROM chat_refs WHERE ref=?6 AND job_id<>j.id)
        AND (j.id=(SELECT job_id FROM chat_refs WHERE ref=?6)
          OR (?2<>'' AND j.recruiter_key=?2)
          OR (?3<>'' AND j.company=?3 AND
             ((?1<>'' AND ?4<>'') OR (r.display_name=?5 AND
              (?1<>'' OR ?4<>'' OR (?7>0 AND ?8<>'' AND
                (EXISTS(SELECT 1 FROM chat_list_previews v WHERE v.job_id=j.id AND v.at_ms/60000=?7/60000 AND v.preview=?8)
                 OR EXISTS(SELECT 1 FROM conversation_messages m WHERE m.job_id=j.id AND m.sent_ms/60000=?7/60000 AND substr(m.body,1,90)=?8))))))))
        LIMIT 2")?;
    let hits=q.query_map(params![field("jobKey"),field("boss"),field("company"),field("title"),field("recruiter"),
        reference,at,field("preview")],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let [(job,key)]=hits.as_slice() else {return Ok(())};
    save_chat_name(db,*job,field("recruiter"))?;
    db.execute("INSERT OR IGNORE INTO chat_refs(ref,job_id) VALUES(?,?)",params![reference,job])?;
    save_time(db,*job,&meta["listTime"])?;
    if list_ms(&meta["listTime"])==0 && at>0 {
        save_time(db,*job,&json!({"at":at,"dateOnly":meta["dateOnly"]}))?;
    }
    let all=inbox::records(db.prepare("SELECT message FROM pending_messages LEFT JOIN chat_display_order o ON o.message_id=-pending_messages.id WHERE thread_id=? ORDER BY o.position IS NULL,o.position,id")?,[id])?;
    let rows=all.as_array().unwrap();
    for start in (0..rows.len()).step_by(49) {
        if start>0 && start+1==rows.len() {break;}
        let chunk=&rows[start..(start+50).min(rows.len())];
        let last=chunk.last().unwrap();
        observe(db,key,&json!({"last":last["sender"],"at":last["at"],"messages":chunk,"read":meta["replyState"]=="已读"}))?;
    }
    let unread=meta["incomingUnread"]==true;
    let updated=db.execute("INSERT INTO chat_list_previews(job_id,preview,unread,at_ms) VALUES(?,?,?,?)
       ON CONFLICT(job_id) DO UPDATE SET preview=coalesce(nullif(excluded.preview,''),preview),
          unread=excluded.unread,at_ms=max(at_ms,excluded.at_ms)
       WHERE excluded.at_ms>=at_ms OR (excluded.at_ms=0 AND excluded.unread=1)",
       params![job,field("preview"),unread,at])?;
    if updated>0 {
        db.execute("INSERT OR REPLACE INTO chat_sync_state(job_id,unread) VALUES(?,?)",params![job,unread])?;
    }
    db.execute("INSERT OR IGNORE INTO recruiter_avatars(recruiter_key,source,image)
        SELECT j.recruiter_key,a.source,a.image FROM jobs j JOIN recruiter_avatars a ON a.id=?
        WHERE j.id=? AND j.recruiter_key IS NOT NULL",params![meta["avatarId"].as_i64(),job])?;
    db.execute("DELETE FROM pending_messages WHERE thread_id=?",[id])?;
    db.execute("DELETE FROM pending_threads WHERE id=?",[id])?;
    Ok(())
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
    assert_eq!(db.query_row("SELECT count(*) FROM jobs",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    assert!(import_card(&db,"demo",&json!({"title":"Dev","company":"C"})).unwrap());
    db.execute("UPDATE jobs SET contacted=1",[]).unwrap();
    bind_pending(&db).unwrap();
    let rows=list(&db).unwrap();
    assert!(rows[0]["id"].as_i64().unwrap()>0);
    assert_eq!(rows.as_array().unwrap().len(),1);
    assert_eq!(history(&db,&json!({"id":rows[0]["id"]})).unwrap()["messages"].as_array().unwrap().len(),2);
}

#[test]
fn list_clock_upgrades_an_unchanged_chat_without_receipt() {
    let schema = include_str!("../schema.sql");
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join("old.db");
    let copy = dir.path().join("copy.db");
    {
        let db = Connection::open(&old).unwrap();
        db.execute_batch(schema.split("CREATE TABLE IF NOT EXISTS chat_list_times").next().unwrap()).unwrap();
        db.execute("INSERT INTO jobs(job_key,url,title,company,recruiter_key) VALUES('demo','url','Dev','C','a')",[]).unwrap();
        observe(&db,"demo",&json!({"last":"me","messages":[{"sender":"me","text":"Hi"}]})).unwrap();
    }
    std::fs::copy(old,&copy).unwrap();
    let db = Connection::open(copy).unwrap();
    db.execute_batch(schema).unwrap();
    db.execute_batch(schema).unwrap();
    assert_eq!(list(&db).unwrap()[0]["at"],0);
    save_time(&db,1,&json!({"at":1700000000000i64})).unwrap();
    let row = &list(&db).unwrap()[0];
    assert_eq!(row["at"],1700000000);
    assert_eq!(row["preview"],"Hi");
    assert_eq!(db.query_row("SELECT receipt_ms FROM job_conversations",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    db.execute("UPDATE jobs SET recruiter_key='b'",[]).unwrap();
    assert_eq!(db.query_row("SELECT count(*) FROM chat_list_times",[],|r|r.get::<_,i64>(0)).unwrap(),0);
}

#[test]
fn position_card_can_link_without_text_but_not_across_recruiters() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    let mut t = json!({"ref":"one","name":"N","title":"Dev","jobKey":"demo","boss":"a",
        "listTime":{"at":1700000000000i64,"dateOnly":true}});
    save_thread(&db,&t).unwrap();
    import_card(&db,"demo",&json!({"title":"Dev","boss":"a"})).unwrap();
    db.execute("UPDATE jobs SET contacted=1",[]).unwrap();
    bind_pending(&db).unwrap();
    assert_eq!(list(&db).unwrap()[0]["dateOnly"],true);
    t["boss"]=json!("b");
    t["ref"]=json!("two");
    assert!(save_thread(&db,&t).unwrap().is_none());
    bind_pending(&db).unwrap();
    assert_eq!(list(&db).unwrap().as_array().unwrap().len(),2);
}

#[test]
fn contact_page_imports_jobs_and_binds_pending_messages() {
    let dir = tempfile::tempdir().unwrap();
    let app = App { path: storage::initialize(dir.path()).unwrap(), key: String::new() };
    let db=Connection::open(&app.path).unwrap();
    let t=json!({"ref":"ref","name":"N","title":"QA","company":"C","jobKey":"new",
        "chat":{"last":"me","messages":[{"sender":"me","text":"Hi"}]}});
    save_thread(&db,&t).unwrap();
    assert!(list(&db).unwrap()[0]["id"].as_i64().unwrap()<0);
    save_thread(&db,&json!({"ref":"ref","name":"N","unread":true})).unwrap();
    for _ in 0..2 {
        run(&app,"jobs",json!([{"key":"new","contacted":true,"contactCard":{"title":"QA","company":"C","boss":"b"}}])).unwrap();
    }
    assert_eq!(list(&db).unwrap().as_array().unwrap().len(),1);
    assert_eq!(list(&db).unwrap()[0]["incomingUnread"],true);
    assert_eq!(db.query_row("SELECT count(*) FROM jobs WHERE job_key='new' AND contacted=1",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    assert_eq!(db.query_row("SELECT count(*) FROM conversation_messages",[],|r|r.get::<_,i64>(0)).unwrap(),1);
}

#[test]
fn snapshot_upgrade_and_full_list_without_reading_messages() {
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join("before.db");
    let copy = dir.path().join("applyst.db");
    {
        let db = Connection::open(&old).unwrap();
        db.execute_batch(include_str!("../schema.sql").split("CREATE TABLE IF NOT EXISTS chat_list_previews").next().unwrap()).unwrap();
        db.execute_batch("PRAGMA user_version=2;
            INSERT INTO jobs(job_key,url,title,company,recruiter_key) VALUES('j','url','Dev','C','b')").unwrap();
    }
    std::fs::copy(old, &copy).unwrap();
    let app = App { path: storage::initialize(dir.path()).unwrap(), key:String::new() };
    let db=Connection::open(&app.path).unwrap();
    let signal=|text:&str| json!({"chatRow":{"ref":"known","name":"A","boss":"b","jobKey":"j",
        "preview":text,"unread":true,"listTime":{"at":1700000000000i64}}});
    for n in 0..4 {
        let batch:Vec<_>=(0..50).map(|i|json!({"chatRow":{"ref":format!("row-{n}-{i}"),"name":"N","unread":true}})).collect();
        run(&app,"jobs",json!(batch)).unwrap();
    }
    for text in ["old","new","new"] {
        run(&app,"jobs",json!([signal(text)])).unwrap();
    }
    let rows=list(&db).unwrap();
    assert_eq!(rows.as_array().unwrap().len(),201);
    assert_eq!(rows[0]["preview"],"new");
    assert_eq!(rows[0]["incomingUnread"],true);
    assert_eq!(db.query_row("SELECT contacted IS NULL FROM jobs",[],|r|r.get::<_,bool>(0)).unwrap(),true);
    assert_eq!(history(&db,&json!({"id":1})).unwrap()["messages"],json!([]));
}

#[test]
fn repair_duplicate_threads_keeps_distinct_messages() {
    let db=Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    for (id,company,role) in [(1,"C","HR"),(2,"NCHR","C"),(3,"D","HR")] {
        let reference=json!(["N",company,role,"/avatar"]).to_string();
        let meta=json!({"recruiter":"N","company":company,"role":role,"at":id,"preview":format!("v{id}")});
        db.execute("INSERT INTO pending_threads(id,ref,meta) VALUES(?,?,?)",params![id,reference,meta.to_string()]).unwrap();
        for key in [0,id] {
            db.execute("INSERT INTO pending_messages(thread_id,identity,message) VALUES(?,?,?)",params![id,key,json!({"text":key.to_string(),"sender":"me"}).to_string()]).unwrap();
        }
    }
    repair_thread_refs(&db).unwrap();
    repair_thread_refs(&db).unwrap();
    save_snapshot(&db,&json!({"ref":json!(["N","NCHR","C","/avatar"]).to_string(),"name":"N","preview":"new"})).unwrap();
    assert_eq!(list(&db).unwrap().as_array().unwrap().len(),2);
    assert_eq!(history(&db,&json!({"id":-1})).unwrap()["messages"].as_array().unwrap().len(),3);
    assert_eq!(history(&db,&json!({"id":-3})).unwrap()["messages"].as_array().unwrap().len(),2);
}

#[test]
fn time_hint_does_not_shadow_history_for_a_different_job() {
    let db=Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    db.execute_batch("INSERT INTO jobs(job_key,url,title,company,recruiter_key,contacted)
        VALUES('job','url','Analyst','C','boss',1);
        INSERT INTO recruiter_profiles(job_id,display_name) VALUES(1,'N');").unwrap();
    let time=json!({"at":1700000000000i64});
    save_time(&db,1,&time).unwrap();
    let thread=json!({"ref":"real","company":"C","name":"N","title":"Developer",
        "listTime":time,"chat":{"last":"me","messages":[{"sender":"me","text":"Hello"}]}});
    save_thread(&db,&thread).unwrap();
    bind_pending(&db).unwrap();
    let rows=list(&db).unwrap();
    assert_eq!(rows.as_array().unwrap().len(),1);
    assert_eq!(rows[0]["preview"],"Hello");
    let id=rows[0]["id"].as_i64().unwrap();
    assert!(id<0);
    assert_eq!(history(&db,&json!({"id":id})).unwrap()["messages"][0]["text"],"Hello");
    assert_eq!(history(&db,&json!({"id":1})).unwrap()["messages"],json!([]));
    db.execute("INSERT INTO chat_sync_state(job_id,unread) VALUES(1,1)",[]).unwrap();
    assert_eq!(list(&db).unwrap().as_array().unwrap().len(),2);
}

#[test]
fn old_duplicate_merges_once_without_showing_contact_only_or_empty_rows() {
    let dir=tempfile::tempdir().unwrap();
    let old=dir.path().join("old.db");
    let stamp=1700000000000i64;
    {
        let db=Connection::open(&old).unwrap();
        db.execute_batch(include_str!("../schema.sql").split("CREATE TABLE IF NOT EXISTS chat_refs").next().unwrap()).unwrap();
        db.execute_batch("PRAGMA user_version=2;
            INSERT INTO jobs(job_key,url,title,company,recruiter_key,contacted) VALUES
              ('demo','url','QA','C','boss',1),('empty','url','QA','D','unrelated',1);
            INSERT INTO recruiter_profiles(job_id,display_name) VALUES (1,'N'),(2,'D');
            INSERT INTO chat_list_previews VALUES(1,'Hi',0,1700000000000);
            INSERT INTO pending_threads(ref,meta) VALUES('empty',json_object('recruiter','D','company','D','at',0))").unwrap();
        observe(&db,"demo",&json!({"last":"me","at":stamp,"messages":[{"key":"1","sender":"me","text":"Hi","at":stamp}]})).unwrap();
        let meta=json!({"company":"C","recruiter":"N","preview":"Hi","at":stamp/1000,"incomingUnread":true});
        db.execute("INSERT INTO pending_threads(ref,meta) VALUES('old',?)",[meta.to_string()]).unwrap();
        for key in ["1","2"] {
            let message=json!({"key":key,"sender":"me","text":if key=="1" {"Hi"} else {"Earlier"},"at":stamp});
            db.execute("INSERT INTO pending_messages(thread_id,identity,message) VALUES(2,?,?)",params![key,message.to_string()]).unwrap();
        }
    }
    std::fs::copy(old,dir.path().join("applyst.db")).unwrap();
    for _ in 0..2 {
        let db=Connection::open(storage::initialize(dir.path()).unwrap()).unwrap();
        let rows=list(&db).unwrap();
        assert_eq!(rows.as_array().unwrap().len(),1);
        assert_eq!(rows[0]["id"],1);
        assert_eq!(rows[0]["incomingUnread"],true);
        assert_eq!(history(&db,&json!({"id":1})).unwrap()["messages"].as_array().unwrap().len(),2);
        save_snapshot(&db,&json!({"name":"N","company":"C","ref":"old","preview":"changed","unread":true})).unwrap();
        assert_eq!(list(&db).unwrap().as_array().unwrap().len(),1);
    }
}

#[test]
fn reverse_sync_keeps_status_and_rejects_unread_or_conflicts() {
    let db=Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    let tx=db.unchecked_transaction().unwrap();
    let mut thread=json!({"name":"N","company":"C","ref":"r","title":"QA","unread":true});
    let position=json!({"ref":"r","detail":{"key":"job","title":"QA","company":"C","boss":"boss",
        "description":"JD","contacted":true,"exchanged":true}});
    save_thread(&tx,&thread).unwrap();
    assert!(!reverse_position(&tx,&position).unwrap());
    thread["unread"]=json!(false);
    for batch in 0..2 {
        let messages:Vec<_>=(0..50).map(|i|json!({"sender":"me","key":format!("{batch}-{i}"),"text":"hello"})).collect();
        thread["chat"]=json!({"last":"me","messages":messages});
        save_thread(&tx,&thread).unwrap();
    }
    let mut conflict=position.clone();
    conflict["detail"]["company"]=json!("other");
    assert!(!reverse_position(&tx,&conflict).unwrap());
    assert_eq!(tx.query_row("SELECT count(*) FROM jobs",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    assert!(reverse_position(&tx,&position).unwrap());
    assert!(tx.query_row("SELECT contacted IS NULL AND description='JD' FROM jobs",[],|r|r.get::<_,bool>(0)).unwrap());
    assert_eq!(tx.query_row("SELECT count(*) FROM conversation_messages",[],|r|r.get::<_,i64>(0)).unwrap(),100);
    assert_eq!(list(&tx).unwrap().as_array().unwrap().len(),1);
}

#[test]
fn recover_contact_card_names_only_for_unique_unclaimed_chats() {
    let dir=tempfile::tempdir().unwrap();
    let path=storage::initialize(dir.path()).unwrap();
    {
        let db=Connection::open(path).unwrap();
        for case in ["unique","missing","multipleJobs","multipleChats","different","uncontacted","noHistory","claimed"] {
            let t=json!({"ref":case,"name":"A","title":"Dev","company":case,"preview":"hello",
                "chat":{"last":"boss","messages":[{"sender":"boss","text":"hello"}]}});
            if case=="noHistory" {
                save_snapshot(&db,&t).unwrap();
            } else {
                save_thread(&db,&t).unwrap();
            }
            if case=="multipleChats" {
                let mut other=t.clone();
                other["ref"]=json!("second");
                other["name"]=json!("B");
                save_thread(&db,&other).unwrap();
            }
            let id:i64=db.query_row("INSERT INTO jobs(job_key,url,title,company,contacted) VALUES(?1,'url','Dev',?1,?2) RETURNING id",
                params![case,case!="uncontacted"],|r|r.get(0)).unwrap();
            if case!="missing" {
                db.execute("INSERT INTO recruiter_profiles(job_id,display_name) VALUES(?,?)",
                    params![id,if case=="different" {"B"} else {case}]).unwrap();
            }
            if case=="multipleJobs" {
                db.execute("INSERT INTO jobs(job_key,url,title,company) VALUES('other','url','Dev',?)",[case]).unwrap();
            }
            if case=="claimed" {
                db.execute("INSERT INTO chat_refs(ref,job_id) VALUES('occupied',?)",[id]).unwrap();
            }
        }
    }
    for _ in 0..2 {
        let db=Connection::open(storage::initialize(dir.path()).unwrap()).unwrap();
        let count=|sql:&str|db.query_row(sql,[],|r|r.get::<_,i64>(0)).unwrap();
        assert_eq!(count("SELECT count(*) FROM pending_threads"),7);
        assert_eq!(count("SELECT count(*) FROM conversation_messages"),2);
        assert_eq!(count("SELECT count(*) FROM jobs j JOIN recruiter_profiles r ON r.job_id=j.id
            JOIN chat_refs c ON c.job_id=j.id WHERE c.ref IN ('unique','missing') AND r.display_name='A' AND j.contacted=1"),2);
    }
}

#[test]
fn opened_chat_repairs_first_paragraph_and_preserves_repeat_on_replay_and_binding() {
    let dir=tempfile::tempdir().unwrap();
    let app=App{path:storage::initialize(dir.path()).unwrap(),key:String::new()};
    let db=Connection::open(&app.path).unwrap();
    let mut thread=json!({"ref":"sample","name":"A","title":"QA","company":"C","unread":false,
        "chat":{"last":"boss","messages":[{"sender":"boss","at":0,"text":"第一段"}]}});
    save_thread(&db,&thread).unwrap();
    thread["chat"]["messages"]=json!([
        {"sender":"boss","at":0,"text":"第一段\n第二段","legacy":"第一段"},
        {"sender":"boss","at":0,"text":"好的"},
        {"sender":"boss","at":0,"text":"好的","occurrence":2}
    ]);
    let replay=||run(&app,"jobs",json!([{"chatThread":thread}])).unwrap();
    let check=|id:i64|{
        let rows=history(&db,&json!({"id":id})).unwrap();
        assert_eq!(rows["messages"].as_array().unwrap().len(),3);
        assert_eq!(rows["messages"][0]["text"],"第一段\n第二段");
        assert_eq!(rows["messages"][2]["text"],"好的");
    };
    replay();
    replay();
    check(-1);
    run(&app,"jobs",json!([{"key":"j","boss":"b","company":"C","title":"QA","recruiterName":"A"}])).unwrap();
    replay();
    check(1);
    assert!(db.query_row("SELECT contacted IS NULL FROM jobs WHERE id=1",[],|r|r.get::<_,bool>(0)).unwrap());
    let mut unread=thread.clone();
    unread["unread"]=json!(true);
    unread["chat"]["messages"][0]["text"]=json!("unread");
    run(&app,"jobs",json!([{"chatThread":unread}])).unwrap();
    check(1);
}

#[test]
fn deep_checkpoint_survives_upgrade_and_invalidates_on_unread_or_missing_text() {
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join("before.db");
    let db = Connection::open(&old).unwrap();
    db.execute_batch(include_str!("../schema.sql").split("CREATE TABLE IF NOT EXISTS deep_chat_checks").next().unwrap()).unwrap();
    db.execute_batch("PRAGMA user_version=2").unwrap();
    let mut t=json!({"ref":"ref","name":"A","preview":"hello","unread":false,"listTime":{"at":1700000000000_i64},
        "chat":{"last":"boss","messages":[{"text":"hello","sender":"boss"}]}});
    save_thread(&db,&t).unwrap();
    drop(db);
    std::fs::copy(old,dir.path().join("applyst.db")).unwrap();
    let path=storage::initialize(dir.path()).unwrap();
    let db=Connection::open(&path).unwrap();
    let rows=|t:&V| [json!({"chatRow":t})];
    assert_eq!(index_deep(&db,"one",&rows(&t)).unwrap()["refresh"],json!(["ref"]));
    let mut audit=json!({"ref":"ref","length":1,"preview":"hello","tail":"hello","complete":false});
    assert_eq!(audit_deep(&db,"one",&audit).unwrap()["verified"],false);
    audit["complete"]=json!(true);
    assert_eq!(audit_deep(&db,"one",&audit).unwrap()["verified"],true);
    drop(db);
    let db=Connection::open(path).unwrap();
    assert_eq!(index_deep(&db,"two",&rows(&t)).unwrap()["resume"],json!(["ref"]));
    assert!(audit_deep(&db,"one",&audit).is_err());
    t["unread"]=json!(true);
    assert_eq!(index_deep(&db,"three",&rows(&t)).unwrap()["refresh"],json!(["ref"]));
    db.execute("DELETE FROM pending_messages",[]).unwrap();
    assert_eq!(audit_deep(&db,"three",&audit).unwrap()["verified"],false);
    assert_eq!(deep_report(&db).unwrap()[0]["reason"],"本地正文校验失败");
}

#[test]
fn replay_prepended_history_preserves_repeats_pagination_and_binding() {
    let dir=tempfile::tempdir().unwrap();
    let path=storage::initialize(dir.path()).unwrap();
    let db=Connection::open(&path).unwrap();
    let mut msgs:Vec<V>=(0..17).map(|i|json!({"sender":"boss","at":0,"text":format!("line{i}")})).collect();
    msgs[6]=msgs[3].clone();
    msgs[6]["occurrence"]=json!(2);
    let save=|part:&[V]| {
        save_thread(&db,&json!({"ref":"example","name":"A","company":"C","title":"QA","unread":false,
            "chat":{"last":"boss","messages":part}})).unwrap();
    };
    save(&msgs[3..]);
    save(&msgs);
    save(&msgs);
    let check=|id:i64| {
        let result=history(&db,&json!({"id":id})).unwrap();
        let items=result["messages"].as_array().unwrap();
        assert_eq!(items.len(),17);
        for (a,b) in items.iter().zip(&msgs) {assert_eq!(a["text"],b["text"]);}
        assert_ne!(items[3]["id"],items[6]["id"]);
        let last=history(&db,&json!({"id":id,"limit":3})).unwrap();
        assert_eq!(last["more"],true);
        assert_eq!(last["messages"][0]["text"],"line14");
    };
    check(-1);
    db.execute("INSERT INTO jobs(job_key,url,title,company,recruiter_key) VALUES('example','url','QA','C','b')",[]).unwrap();
    save_chat_name(&db,1,"A").unwrap();
    bind_pending(&db).unwrap();
    check(1);
    save(&msgs);
    check(1);
}

#[test]
fn old_copy_corrects_arrival_order_from_overlapping_batches() {
    let dir=tempfile::tempdir().unwrap();
    let old=dir.path().join("before.db");
    let db=Connection::open(&old).unwrap();
    let schema=include_str!("../schema.sql");
    let a=schema.find("-- Negative message ids").unwrap();
    let b=schema.find("CREATE TABLE IF NOT EXISTS chat_list_times").unwrap();
    db.execute_batch(&format!("{}{}",&schema[..a],&schema[b..])).unwrap();
    db.execute_batch("PRAGMA user_version=2; INSERT INTO pending_threads(ref,meta) VALUES('sample','{}');").unwrap();
    let msgs:Vec<V>=(0..67).map(|i|json!({"sender":"me","text":format!("m{i}"),"at":0})).collect();
    for m in msgs[53..].iter().chain(&msgs[..53]) {
        db.execute("INSERT INTO pending_messages(thread_id,identity,message) VALUES(1,?,?)",
           params![json!(["me",0,m["text"]]).to_string(),m.to_string()]).unwrap();
    }
    drop(db);
    std::fs::copy(old,dir.path().join("applyst.db")).unwrap();
    let db=Connection::open(storage::initialize(dir.path()).unwrap()).unwrap();
    for part in [&msgs[..50],&msgs[49..]] {
        save_thread(&db,&json!({"ref":"sample","name":"A","unread":false,
            "chat":{"last":"me","messages":part}})).unwrap();
    }
    let result=history(&db,&json!({"id":-1,"limit":100})).unwrap();
    let items=result["messages"].as_array().unwrap();
    assert_eq!(items.len(),67);
    for (a,b) in items.iter().zip(&msgs) {assert_eq!(a["text"],b["text"]);}
}
