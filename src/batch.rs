use super::*;
use rusqlite::OptionalExtension;

fn today(db: &Connection) -> rusqlite::Result<String> {
    db.query_row("SELECT date('now','+8 hours')", [], |r| r.get(0))
}

pub fn record_usage(db: &Connection, p: &V) -> ResultV {
    let used = p["used"].as_i64().filter(|n| (0..=150).contains(n)).ok_or("沟通记录数量无效")?;
    let at = p["at"].as_i64().ok_or("缺少沟通记录核对时间")?;
    let tx = db.unchecked_transaction()?;
    let changed = tx.execute(
        "INSERT INTO greeting_usage(day,used,observed_ms)
         SELECT ?1,?2,?3 WHERE ?1=date('now','+8 hours') AND ?1=date(?3/1000,'unixepoch','+8 hours')
            AND ?3 BETWEEN unixepoch('subsec')*1000-900000 AND unixepoch('subsec')*1000+5000
         ON CONFLICT(day) DO UPDATE SET used=excluded.used,observed_ms=excluded.observed_ms
         WHERE excluded.observed_ms>observed_ms AND excluded.used>=used",
        params![p["day"].as_str(),used,at])?;
    if changed == 1 {
        connector::event(&tx,"extension","沟通记录","额度核对",false,
            &format!("今日已打招呼 {used} 次"))?;
    }
    tx.commit()?;
    Ok(json!(changed == 1))
}

fn quota(db: &Connection, day: &str) -> rusqlite::Result<Option<(i64,i64,String)>> {
    db.query_row("SELECT used,committed,strftime('%H:%M',observed_ms/1000,'unixepoch','+8 hours')
        FROM greeting_budget WHERE day=?", [day],
        |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()
}

fn used(db: &Connection, day: &str) -> rusqlite::Result<i64> {
    db.query_row(
        "SELECT count(DISTINCT q.job_id) FROM batch_tasks b JOIN delivery_queue q ON q.id=b.task
        WHERE b.day=? AND (attempted OR q.state='queued')",
        [day],
        |r| r.get(0),
    )
}

fn preview(db: &Connection, day: &str) -> ResultV {
    let rows=inbox::records(db.prepare("SELECT json_object('id',j.id,'item',i.id,'title',j.title,'company',j.company,
      'url',j.url,'boss',j.recruiter_key,'description',j.description,'salary',j.salary,'location',j.location,'experience',j.experience,
      'priority',i.priority,'recruiterName',r.display_name,'recruiterRole',r.role,
      'attach',coalesce(o.attach,0),'body',trim(coalesce(i.greeting,a.draft,j.body,'')))
      FROM apply_plan_items i JOIN apply_plans p ON i.plan_id=p.id JOIN inbox j ON j.id=i.job_id
      LEFT JOIN assistant_jobs a ON a.session=p.session AND a.kind='pool' AND a.job=j.id
      LEFT JOIN plan_options o ON o.item=i.id LEFT JOIN recruiter_profiles r ON r.job_id=j.id
      WHERE i.status='pending' AND i.scheduled_date=? AND j.status IN ('new','draft')
      ORDER BY i.priority,i.id")?,[day])?;
    let mut seen = std::collections::HashSet::new();
    let mut attach = false;
    let items = rows.as_array().ok_or("读取计划失败")?;
    if items.is_empty() {
        return Err("今天没有待授权岗位".into());
    }
    for r in items {
        if !seen.insert(r["id"].as_i64()) {
            return Err("跨会话存在重复岗位，请先将重复项退回待处理".into());
        }
        if r["boss"].as_str().unwrap_or("").trim().is_empty() {
            return Err(format!("岗位 #{} 缺少招聘者，请补采或退回待处理", r["id"]).into());
        }
        attach |= r["attach"] == 1;
    }
    let (image, filename): (String, String) = if attach {
        db.query_row(
            "SELECT image,filename FROM preferences WHERE id=1 AND image!=''",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or("请导入图片简历或取消附件")?
    } else {
        Default::default()
    };
    let snapshot = quota(db,day)?;
    let occupied = match &snapshot {
        Some((_,committed,_)) => committed + db.query_row(
            "SELECT count(*) FROM delivery_queue q JOIN batch_tasks b ON b.task=q.id
             WHERE b.day=? AND q.state='queued'",[day],|r|r.get::<_,i64>(0))?,
        None => used(db,day)?,
    };
    let overlap: i64 = db.query_row(
        "SELECT count(DISTINCT q.job_id) FROM batch_tasks b JOIN delivery_queue q ON q.id=b.task
         WHERE b.day=? AND (b.attempted OR q.state='queued')
           AND q.job_id IN (SELECT value->>'id' FROM json_each(?))",
        params![day, rows.to_string()], |r| r.get(0),
    )?;
    if occupied + items.len() as i64 - (if snapshot.is_some() {0} else {overlap}) > 150 {
        return Err("今日剩余预算不足，请重新排期".into());
    }
    Ok(json!({"day":day,"rows":rows,"image":image,"filename":filename,"used":occupied,
        "greetingUsed":snapshot.as_ref().map(|s|s.0),"greetingRemaining":snapshot.map(|s|150-s.0)}))
}

fn return_item(tx: &Connection, p: &V, bulk: bool) -> ResultV {
    let item = p["item"].as_i64().ok_or("缺少计划项")?;
    let job = p["id"].as_i64().ok_or("缺少岗位")?;
    if bulk {
        let date = p["date"].as_str().ok_or("缺少排期日期")?;
        let task = match &p["task"] {
            V::Null => None,
            value => Some(value.as_i64().ok_or("无效的授权任务")?),
        };
        let current:bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM apply_plan_items i JOIN inbox j ON j.id=i.job_id
             WHERE i.id=?1 AND i.job_id=?2 AND i.scheduled_date=?3 AND j.task IS ?4
             AND (j.task IS NULL OR EXISTS(SELECT 1 FROM batch_tasks b WHERE b.task=j.task)))",
            params![item, job, date, task], |row| row.get(0),
        )?;
        if !current {
            return Err("排期或授权已变化，本次未取消，请重新选择".into());
        }
    }
    // The revoke_item trigger cancels this item's queued authorization.
    let session: String = tx.query_row(
        "UPDATE apply_plan_items SET status='removed',
           greeting=coalesce(greeting,
             (SELECT draft FROM assistant_jobs WHERE session=(SELECT session FROM apply_plans WHERE id=apply_plan_items.plan_id)
              AND kind='pool' AND job=?2),
             (SELECT body FROM jobs WHERE id=?2))
         WHERE id=?1 AND job_id=?2 AND status='pending'
           AND EXISTS(SELECT 1 FROM inbox WHERE id=?2 AND status IN ('new','draft','queued'))
           AND NOT EXISTS(SELECT 1 FROM delivery_queue WHERE job_id=?2 AND state!='cancelled'
             AND (item_id IS NOT ?1 OR state!='queued'))
         RETURNING (SELECT session FROM apply_plans WHERE id=plan_id)",
        params![item, job], |row| row.get(0),
    ).optional()?.ok_or("岗位状态已变化，无法退回待处理")?;
    tx.execute("DELETE FROM plan_skips WHERE item=?", [item])?;
    tx.execute(
        "DELETE FROM assistant_jobs WHERE session=?1 AND job=?2 AND kind='pool'
         AND NOT EXISTS(SELECT 1 FROM apply_plan_items i JOIN apply_plans p ON p.id=i.plan_id
           WHERE p.session=?1 AND i.job_id=?2 AND i.status='pending')",
        params![session, job],
    )?;
    tx.execute(
        "UPDATE jobs SET body='',draft_updated_at=NULL WHERE id=?1 AND body!=''
         AND NOT EXISTS(SELECT 1 FROM apply_plan_items WHERE job_id=?1 AND status='pending')",
        [job],
    )?;
    Ok(V::Null)
}

// Compare the fields a return can change and the facts that affect eligibility.
fn return_snapshot(db: &Connection, items: &V) -> ResultV {
    inbox::records(db.prepare(
        "SELECT json_object('item',i.id,'id',j.id,'plan',p.id,'session',p.session,
           'date',i.scheduled_date,'priority',i.priority,'status',i.status,'greeting',i.greeting,
           'attach',o.attach,'body',j.body,'updated',j.draft_updated_at,'state',j.status,
           'boss',j.recruiter_key,'title',j.title,'company',j.company,
           'candidate',a.job IS NOT NULL,'draft',a.draft,
           'pending',(SELECT json_group_array(id ORDER BY id) FROM apply_plan_items
                      WHERE job_id=j.id AND status='pending'))
         FROM json_each(?1) src
         JOIN apply_plan_items i ON i.id=json_extract(src.value,'$.item')
         JOIN apply_plans p ON p.id=i.plan_id
         JOIN inbox j ON j.id=i.job_id
         LEFT JOIN assistant_jobs a ON a.session=p.session AND a.job=j.id AND a.kind='pool'
         LEFT JOIN plan_options o ON o.item=i.id
         ORDER BY src.key"
    )?, [items.to_string()])
}

fn undo_return(tx: &Connection, p: &V) -> ResultV {
    let (saved, expected): (String, String) = tx.query_row(
        "SELECT before_json,after_json FROM plan_return_undo WHERE token=?",
        [p["token"].as_str()], |row| Ok((row.get(0)?,row.get(1)?))
    ).optional()?.ok_or("这次取消已撤销或已被新的操作替换")?;
    let before: V = serde_json::from_str(&saved)?;
    let after: V = serde_json::from_str(&expected)?;
    let current = return_snapshot(tx, &before)?;
    if current != after {
        return Err("岗位、候选或排期已变化，无法撤销本批取消".into());
    }
    let mut restored = Vec::new();
    for (index, row) in before.as_array().ok_or("无效的撤销记录")?.iter().enumerate() {
        let job = row["id"].as_i64();
        let item = row["item"].as_i64();
        if row["candidate"] == 1 && after[index]["candidate"] == 0 {
            tx.execute("INSERT INTO assistant_jobs(session,kind,job,draft) VALUES(?,'pool',?,?)",
                params![row["session"].as_str(), job, row["draft"].as_str()])?;
        }
        if row["body"] != after[index]["body"] {
            tx.execute("UPDATE jobs SET body=?,draft_updated_at=? WHERE id=?",
                params![row["body"].as_str(), row["updated"].as_str(), job])?;
        }
        // Reuse the original plan item and its quota triggers. Cancelled tasks stay cancelled.
        if tx.execute("UPDATE apply_plan_items SET status='pending',greeting=?
                       WHERE id=? AND job_id=? AND status='removed'",
            params![row["greeting"].as_str(),item,job])? != 1 {
            return Err("计划项已变化，无法恢复".into());
        }
        restored.push(json!({"item":item,"id":job}));
    }
    tx.execute("DELETE FROM plan_return_undo", [])?;
    Ok(json!(restored))
}

pub fn run(db: &Connection, op: &str, p: &V) -> ResultV {
    let tx = db.unchecked_transaction()?;
    let day = today(&tx)?;
    tx.execute("UPDATE delivery_queue SET state='cancelled',authorized_until=0
        WHERE state='queued' AND id IN (SELECT task FROM batch_tasks WHERE day!=? OR expires<=unixepoch())",[&day])?;
    let timed_out = tx.execute(
        "UPDATE delivery_queue SET state='review',result_detail='扩展回执超时，请人工核实'
        WHERE state='sending' AND claimed_at<datetime('now','-3 minutes')",
        [],
    )?;
    if timed_out > 0 {
        crate::conversations::reconcile(&tx, None)?;
    }
    tx.execute("INSERT OR IGNORE INTO delivery_days(day) VALUES(?)", [&day])?;
    let (paused, exhausted, reason): (bool, bool, String) = tx.query_row(
        "SELECT paused,exhausted,reason FROM delivery_days WHERE day=?",
        [&day],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let snapshot = quota(&tx,&day)?;
    let greeting_used = snapshot.as_ref().map(|s|s.0);
    let exhausted = exhausted || snapshot.as_ref().is_some_and(|s|s.1>=150);
    let value = match op {
        "delivery_progress" => {
            let (scheduled,completed):(i64,i64)=tx.query_row("SELECT count(*),count(DISTINCT job_id) FILTER(WHERE status='done') FROM apply_plan_items WHERE scheduled_date=? AND status!='removed'",[&day],|r|Ok((r.get(0)?,r.get(1)?)))?;
            let issues=inbox::records(tx.prepare("SELECT json_object('id',job_id,'status',coalesce(o.outcome,state),'reason',result_detail,'stages',stages)
           FROM delivery_queue q LEFT JOIN batch_tasks b ON b.task=q.id LEFT JOIN delivery_outcomes o ON o.task=q.id
           WHERE state='review' OR (day=? AND o.outcome='failed' AND q.id NOT IN (SELECT task FROM delivery_resets)) ORDER BY q.id DESC LIMIT 150")?,[&day])?;
            let ready:i64=tx.query_row("SELECT count(*) FROM batch_tasks JOIN delivery_queue ON task=id WHERE day=? AND state='queued'",[&day],|r|r.get(0))?;
            let occupied:i64=tx.query_row("SELECT count(*) FROM (
              SELECT job_id FROM apply_plan_items WHERE scheduled_date=?1 AND status!='removed'
              UNION SELECT q.job_id FROM batch_tasks b JOIN delivery_queue q ON q.id=b.task
              WHERE b.day=?1 AND (b.attempted OR q.state='queued')
            )",[&day],|r|r.get(0))?;
            let occupied = if let Some((_,committed,_))=&snapshot {
                tx.query_row("SELECT coalesce((SELECT total FROM plan_budget WHERE day=?),?)",
                    params![day,committed],|r|r.get(0))?
            } else { occupied };
            let undo = tx.query_row(
                "SELECT token,json_array_length(before_json) FROM plan_return_undo",
                [], |r| Ok(json!({"token":r.get::<_,String>(0)?,"count":r.get::<_,i64>(1)?}))
            ).optional()?;
            let (planned, failed, reviews, attempts, claimed): (i64,i64,i64,i64,i64) = tx.query_row(
                "WITH tasks AS (
                    SELECT q.job_id,coalesce(o.outcome,q.state) state,b.attempted FROM delivery_queue q JOIN batch_tasks b ON b.task=q.id
                    LEFT JOIN delivery_outcomes o ON o.task=q.id AND o.task NOT IN (SELECT task FROM delivery_resets) WHERE b.day=?1
                 ), planned AS (
                    SELECT job_id FROM apply_plan_items WHERE scheduled_date=?1 AND status!='removed'
                    UNION SELECT job_id FROM tasks WHERE state!='cancelled'
                 )
                 SELECT (SELECT count(*) FROM planned),
                        count(DISTINCT job_id) FILTER(WHERE state='failed'),
                        count(DISTINCT job_id) FILTER(WHERE state='review'),
                        count(*) FILTER(WHERE attempted=1),
                        count(DISTINCT job_id) FILTER(WHERE attempted=1) FROM tasks",
                [&day], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?;
            json!({"day":day,"undo":undo,"paused":paused,"exhausted":exhausted,"reason":reason,"used":match greeting_used {Some(n)=>n,None=>used(&tx,&day)?},
                "greetingUsed":greeting_used,"greetingRemaining":greeting_used.map(|n|if exhausted {0} else {150-n}),
                "greetingAt":snapshot.as_ref().map(|s|&s.2),"occupied":occupied,"limit":150,"scheduled":scheduled,"completed":completed,"ready":ready,"issues":issues,
                "plannedJobs":planned,"failedJobs":failed,"reviewJobs":reviews,"attempts":attempts,"claimedJobs":claimed})
        }
        "batch_reset_failed" => {
            let rows = p["items"].as_array().filter(|r| !r.is_empty() && r.len() <= 150)
                .ok_or("请选择失败的岗位")?;
            if p["day"] != day { return Err("日期已变化，请刷新".into()); }
            for row in rows {
                let changed = tx.execute(
                    "INSERT INTO delivery_resets(task) SELECT task FROM resettable_failures
                     WHERE task=? AND job_id=? AND item_id=?",
                    params![row["task"].as_i64(),row["id"].as_i64(),row["item"].as_i64()])?;
                if changed != 1 { return Err("岗位已沟通、已重新安排或状态已变化，本次未重置".into()); }
                tx.execute("UPDATE apply_plan_items SET status='pending',scheduled_date=? WHERE id=?",
                    params![day,row["item"].as_i64()])?;
            }
            json!({"count":rows.len()})
        }
        "batch_pause" => {
            if p["day"] != day || exhausted {
                return Err("执行日或额度已变化".into());
            }
            tx.execute(
                "UPDATE delivery_days SET paused=? WHERE day=?",
                params![p["paused"].as_bool().ok_or("缺少暂停状态")?, day],
            )?;
            json!(true)
        }
        "batch_skip" => {
            if let Some(items) = p.get("items") {
                let items = items.as_array().filter(|rows| !rows.is_empty()).ok_or("请选择要取消的计划")?;
                let before = return_snapshot(&tx, &p["items"])?;
                for row in items {
                    return_item(&tx, row, true)?;
                }
                let after = return_snapshot(&tx, &before)?;
                let token = uuid::Uuid::new_v4().to_string();
                tx.execute("INSERT OR REPLACE INTO plan_return_undo(slot,token,before_json,after_json)
                            VALUES(1,?,?,?)", params![token,before.to_string(),after.to_string()])?;
                json!({"token":token,"count":items.len()})
            } else {
                return_item(&tx, p, false)?;
                json!(true)
            }
        }
        "batch_undo_skip" => undo_return(&tx,p)?,
        "batch_preview" => preview(&tx, &day)?,
        "batch_authorize" => {
            let snapshot = preview(&tx, &day)?;
            if exhausted || p["confirmed"] != true || p["expected"] != snapshot {
                return Err("批次内容或额度已变化，请重新核对".into());
            }
            for row in snapshot["rows"].as_array().unwrap() {
                let body = row["body"].as_str().unwrap_or("");
                let attach = row["attach"] == 1;
                tx.execute("INSERT INTO delivery_queue(job_id,item_id,recruiter_key,confirmed_body,title,company,image,filename,authorized_until)
            VALUES(?,?,?,?,?,?,?,?,unixepoch(date('now','+8 hours'),'+1 day','-8 hours'))",
            params![row["id"].as_i64(),row["item"].as_i64(),row["boss"].as_str(),if body.is_empty(){"平台默认招呼"}else{body},row["title"].as_str(),row["company"].as_str(),
            if attach{snapshot["image"].as_str().unwrap()}else{""},if attach{snapshot["filename"].as_str().unwrap()}else{""}])?;
                tx.execute("INSERT INTO batch_tasks(task,day,use_default,expires) SELECT id,?,?,authorized_until FROM delivery_queue WHERE id=?",params![day,body.is_empty(),tx.last_insert_rowid()])?;
            }
            json!(true)
        }
        "claim_v3" if paused || exhausted => V::Null,
        "claim_v3" => {
            let task=tx.query_row("UPDATE delivery_queue SET state='sending',claimed_at=CURRENT_TIMESTAMP,authorized_until=0
          WHERE id=(SELECT min(q.id) FROM eligible_queue q JOIN batch_tasks b ON q.id=b.task
            WHERE q.authorized_until>unixepoch() AND b.day=? AND b.expires>unixepoch())
          RETURNING id",[&day],|r|r.get::<_,i64>(0)).optional()?;
            if let Some(id) = task {
                tx.execute("UPDATE batch_tasks SET attempted=1 WHERE task=?", [id])?;
                let data:String=tx.query_row("SELECT json_object('id',q.id,'title',q.title,'url',j.url,'boss',q.recruiter_key,'body',iif(b.use_default,'',q.confirmed_body),'image',q.image,'expires',b.expires,'platformDefault',b.use_default)
            FROM delivery_queue q JOIN jobs j ON j.id=q.job_id JOIN batch_tasks b ON b.task=q.id WHERE q.id=?",[id],|r|r.get(0))?;
                serde_json::from_str(&data)?
            } else {
                V::Null
            }
        }
        _ => return Err("未知投递操作".into()),
    };
    tx.commit()?;
    Ok(value)
}

pub fn receipt(db: &Connection, id: i64, p: &V) -> Result<bool, Box<dyn std::error::Error>> {
    let day = db
        .query_row("SELECT day FROM batch_tasks WHERE task=?", [id], |r| {
            r.get::<_, String>(0)
        })
        .optional()?;
    if let Some(day) = day {
        let stage = |k: &str| match p[k].as_str() {
            Some("ok") => "已确认",
            Some("none") => "未执行",
            _ => "待核实",
        };
        let stages = format!(
            "会话 {} · 文字 {} · 附件 {}",
            stage("conversation"),
            stage("text"),
            stage("attachment")
        );
        if p["state"] == "sent" {
            let image: bool = db.query_row(
                "SELECT image!='' FROM delivery_queue WHERE id=?",
                [id],
                |r| r.get(0),
            )?;
            if p["conversation"] != "ok" || p["text"] != "ok" || (image && p["attachment"] != "ok")
            {
                return Err("投递回执不完整".into());
            }
        }
        db.execute(
            "UPDATE batch_tasks SET stages=? WHERE task=?",
            params![stages, id],
        )?;
        if p["quota"] == true {
            db.execute("UPDATE delivery_days SET exhausted=1,paused=1,reason='平台提示今日沟通额度已耗尽，当天停止执行' WHERE day=?",[&day])?;
        }
        return Ok(p["state"] == "review"
            && p["precheckFailed"] == true
            && p["quota"].is_null()
            && ["conversation", "text", "attachment"].iter().all(|k| p[*k] == "none"));
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (tempfile::TempDir, App, Connection, String) {
        let dir = tempfile::tempdir().unwrap();
        let app = App {
            path: storage::initialize(dir.path()).unwrap(),
            key: String::new(),
        };
        let db = Connection::open(&app.path).unwrap();
        let day = today(&db).unwrap();
        for session in ["a", "b"] {
            crate::run(
                &app,
                "session_save",
                json!({"session":session,"title":"test","history":{"messages":[]}}),
            )
            .unwrap();
            db.execute(
                "INSERT INTO apply_plans VALUES(?1,?1,?2,?2,150,150,'selection','mock')",
                params![session, day],
            )
            .unwrap();
        }
        crate::run(
            &app,
            "jobs",
            json!([{"key":"a","title":"开发","boss":"a"},{"key":"b","title":"设计","boss":"b"}]),
        )
        .unwrap();
        db.execute("INSERT INTO apply_plan_items(plan_id,job_id,scheduled_date,priority,greeting) VALUES('a',1,?1,2,'您好'),('b',2,?1,1,'')",[&day]).unwrap();
        (dir, app, db, day)
    }
    #[test]
    fn contact_confirms_review_in_either_order() {
        let (_dir, app, _db, _) = fixture();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        let expected = call("batch_preview", V::Null);
        call("batch_authorize", json!({"confirmed":true,"expected":expected}));
        for early in [true, false] {
            let task = call("claim_v3", V::Null);
            let signal = json!([{"key":task["boss"],"contacted":true}]);
            if early {
                call("jobs", signal.clone());
            }
            call("result", json!({"id":task["id"],"state":"review"}));
            if !early {
                assert_eq!(call("delivery_progress", V::Null)["reviewJobs"], 1);
            }
            call("jobs", signal);
            assert_eq!(call("delivery_progress", V::Null)["reviewJobs"], 0);
        }
        let rows = call("plan_rows", V::Null);
        assert_eq!(rows.as_array().unwrap().len(), 2);
        assert!(rows.as_array().unwrap().iter().all(|r| r["status"] == "sent"));
        assert!(call("claim_v3", V::Null).is_null());
    }

    #[test]
    fn precheck_skip_allows_next_claim_without_contact() {
        let (_dir, app, db, _day) = fixture();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        let expected = call("batch_preview", V::Null);
        call("batch_authorize", json!({"confirmed":true,"expected":expected}));
        let first = call("claim_v3", V::Null);
        assert_eq!(first["boss"], "b");
        call("result", json!({"id":first["id"],"state":"review","precheckFailed":true,
            "conversation":"none","text":"none","attachment":"none","detail":"招聘者标识缺失或不匹配"}));
        let progress = call("delivery_progress", V::Null);
        assert_eq!(progress["issues"][0]["status"], "failed");
        assert_eq!(call("job_detail",json!({"id":2}))["status"],"new");
        db.execute("UPDATE jobs SET contacted=1 WHERE id=2", []).unwrap();
        assert_eq!(call("job_detail",json!({"id":2}))["status"],"contacted");
        assert_eq!(progress["plannedJobs"], 2);
        assert_eq!(progress["failedJobs"], 1);
        assert_eq!(progress["attempts"], 1);
        assert_eq!(progress["issues"][0]["reason"], "招聘者标识缺失或不匹配");
        assert_eq!(progress["completed"], 0);
        let next = call("claim_v3", V::Null);
        assert_eq!(next["boss"], "a");
        call("result", json!({"id":next["id"],"state":"skipped","detail":"已经沟通"}));
        assert!(db.query_row("SELECT contacted FROM jobs WHERE id=1", [], |r| r.get::<_,bool>(0)).unwrap());
        let all = call("delivery_progress", V::Null);
        assert_eq!(all["plannedJobs"], 2);
        assert_eq!(all["failedJobs"], 1);
        assert_eq!(all["attempts"], 2);
        assert_eq!(all["completed"], 0);
    }

    #[test]
    fn reset_failures_requires_fresh_authorization() {
        let (_dir, app, db, day) = fixture();
        let call = |op,p| crate::run(&app,op,p).unwrap();
        let expected = call("batch_preview",V::Null);
        call("batch_authorize",json!({"expected":expected,"confirmed":true}));
        for _ in 0..2 {
            let job = call("claim_v3",V::Null);
            call("result",json!({"id":job["id"],"state":"review","precheckFailed":true,
                "conversation":"none","text":"none","attachment":"none","detail":"未找到招聘者标识"}));
        }
        let rows = call("plan_rows",V::Null);
        assert_eq!(rows.as_array().unwrap().len(),2);
        assert!(rows.as_array().unwrap().iter().all(|r| r["resettable"]==true));
        let request = json!({"day":day,"items":rows});
        db.execute("UPDATE jobs SET contacted=1 WHERE id=?", [rows[1]["id"].as_i64()]).unwrap();
        assert!(crate::run(&app,"batch_reset_failed",request.clone()).is_err());
        assert_eq!(call("delivery_progress",V::Null)["failedJobs"],2);
        db.execute("UPDATE jobs SET contacted=NULL",[]).unwrap();
        assert_eq!(call("batch_reset_failed",request.clone())["count"],2);
        assert!(crate::run(&app,"batch_reset_failed",request).is_err());
        assert!(call("claim_v3",V::Null).is_null());
        assert_eq!(call("batch_preview",V::Null)["rows"],expected["rows"]);
        let p = call("delivery_progress",V::Null);
        assert_eq!(p["failedJobs"],0);
        assert_eq!(p["claimedJobs"],2);
        assert_eq!(p["attempts"],2);
        assert_eq!(p["ready"],0);
        assert_eq!(p["occupied"],2);
        assert!(rows.as_array().unwrap().iter().all(|r|r["executedAt"].is_string()));
        let retry = call("batch_preview",V::Null);
        call("batch_authorize",json!({"expected":retry,"confirmed":true}));
        let after=call("delivery_progress",V::Null);
        assert_eq!(after["used"],2);
        assert_eq!(after["occupied"],2);
        assert_eq!(after["ready"],2);
    }

    #[test]
    fn review_keeps_its_receipt_and_allows_next_claim() {
        for (flag, stage) in [(true, "unknown"), (false, "none")] {
            let (_dir, app, _db, _day) = fixture();
            let call = |op, p| crate::run(&app, op, p).unwrap();
            let expected = call("batch_preview", V::Null);
            call("batch_authorize", json!({"confirmed":true,"expected":expected}));
            let first = call("claim_v3", V::Null);
            call("result", json!({"id":first["id"],"state":"review","precheckFailed":flag,
                "conversation":stage,"text":"none","attachment":"none"}));
            assert_eq!(call("delivery_progress", V::Null)["issues"][0]["status"], "review");
            assert_eq!(call("claim_v3", V::Null)["boss"], "a");
            assert_eq!(call("job_detail", json!({"id":2}))["status"], "review");
            assert!(call("claim_v3", V::Null).is_null());
        }
    }

    #[test]
    fn upgrade_keeps_review_and_allows_next_claim() {
        let (_dir, app, db, _) = fixture();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        let expected = call("batch_preview", V::Null);
        call("batch_authorize", json!({"confirmed":true,"expected":expected}));
        let first = call("claim_v3", V::Null);
        call("result", json!({"id":first["id"],"state":"review","detail":"旧回执"}));
        db.execute_batch("DROP VIEW eligible_queue;
            CREATE VIEW eligible_queue AS SELECT id,authorized_until FROM delivery_queue
            WHERE state='queued' AND NOT EXISTS(SELECT 1 FROM delivery_queue WHERE state IN ('sending','review'));").unwrap();
        assert!(call("claim_v3", V::Null).is_null());
        drop(db);
        let copy = tempfile::tempdir().unwrap();
        std::fs::copy(&app.path, copy.path().join("applyst.db")).unwrap();
        let upgraded = App { path: storage::initialize(copy.path()).unwrap(), key: String::new() };
        let read = |op| crate::run(&upgraded, op, V::Null).unwrap();
        assert_eq!(read("delivery_progress")["issues"][0]["reason"], "旧回执");
        assert_eq!(read("claim_v3")["boss"], "a");
    }

    #[test]
    fn invalid_recipient_does_not_block_next_job() {
        let (_dir, app, db, _) = fixture();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        let expected = call("batch_preview", V::Null);
        call("batch_authorize", json!({"confirmed":true,"expected":expected}));
        db.execute("UPDATE jobs SET recruiter_key='changed' WHERE id=2", []).unwrap();
        assert_eq!(call("claim_v3", V::Null)["boss"], "a");
    }

    #[test]
    fn order_quota_and_review() {
        let (_dir, app, db, day) = fixture();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        let batch = call("batch_preview", V::Null);
        assert_eq!(batch["rows"][0]["id"], 2);
        assert!(crate::run(&app, "batch_authorize", json!({"expected":batch})).is_err());
        assert!(call("claim_v3", V::Null).is_null());
        call(
            "batch_authorize",
            json!({"confirmed":true,"expected":batch}),
        );
        assert_eq!(call("delivery_progress", V::Null)["ready"], 2);
        assert_eq!(call("plan_rows", V::Null)[0]["status"], "ready");
        assert!(call("claim", V::Null).is_null());
        call("batch_pause", json!({"day":day,"paused":true}));
        assert!(call("claim_v3", V::Null).is_null());
        call("batch_pause", json!({"day":day,"paused":false}));
        let first = call("claim_v3", V::Null);
        assert_eq!(first["title"], "设计");
        assert_eq!(first["body"], "");
        assert!(call("claim_v3", V::Null).is_null());
        call(
            "result",
            json!({"id":first["id"],"state":"sent","conversation":"ok","text":"ok","attachment":"none","detail":"模拟回执"}),
        );
        let second = call("claim_v3", V::Null);
        assert_eq!(second["body"], "您好");
        call(
            "result",
            json!({"id":second["id"],"state":"review","quota":true,"detail":"今日额度耗尽"}),
        );
        let p = call("delivery_progress", V::Null);
        assert_eq!(p["exhausted"], true);
        assert_eq!(p["used"], 2);
        assert_eq!(p["issues"][0]["id"], 1);
        assert_eq!(p["completed"], 1);
        assert!(crate::run(&app, "batch_pause", json!({"day":day,"paused":false})).is_err());
        assert!(call("claim_v3", V::Null).is_null());
        drop(db);
    }
    #[test]
    fn edits_expiry_and_skip() {
        let (_dir, app, db, _day) = fixture();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        let batch = call("batch_preview", V::Null);
        db.execute(
            "UPDATE apply_plan_items SET greeting='修改' WHERE job_id=1",
            [],
        )
        .unwrap();
        assert!(crate::run(
            &app,
            "batch_authorize",
            json!({"confirmed":true,"expected":batch})
        )
        .is_err());
        call(
            "batch_authorize",
            json!({"confirmed":true,"expected":call("batch_preview",V::Null)}),
        );
        db.execute("UPDATE jobs SET title='修改' WHERE id=2", [])
            .unwrap();
        assert_eq!(call("delivery_progress", V::Null)["ready"], 1);
        db.execute("UPDATE batch_tasks SET expires=0", []).unwrap();
        assert!(call("claim_v3", V::Null).is_null());
        assert_eq!(call("delivery_progress", V::Null)["ready"], 0);
        call("batch_skip", json!({"item":1,"id":1}));
        assert_eq!(
            call("batch_preview", V::Null)["rows"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
    #[test]
    fn cancel_selected_items_together() {
        let (_dir, app, _db, day) = fixture();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        let initial = json!({"items":[{"item":1,"id":1,"date":day,"task":null},
                                      {"item":2,"id":2,"date":day,"task":null}]});
        let batch = call("batch_preview", V::Null);
        call("batch_authorize", json!({"confirmed":true,"expected":batch}));
        assert!(crate::run(&app,"batch_skip",initial).is_err());
        let rows = call("plan_rows", V::Null);
        let items: Vec<V> = rows.as_array().unwrap().iter().map(|row|
            json!({"id":row["id"],"item":row["item"],"task":row["task"],"date":row["date"]})
        ).collect();
        assert_eq!(items.len(), 2);
        let mut stale = items.clone();
        stale[1]["date"] = json!("2000-01-01");
        for request in [json!({"items":[]}),json!({"items":stale}),json!({"items":[items[0],items[0]]})] {
            assert!(crate::run(&app,"batch_skip",request).is_err());
            assert_eq!(call("delivery_progress", V::Null)["ready"], 2);
            assert_eq!(call("plan_rows", V::Null), rows);
        }
        call("batch_skip",json!({"items":items}));
        assert_eq!(call("plan_rows", V::Null),json!([]));
        for id in [1,2] {
            assert_eq!(call("job_detail",json!({"id":id}))["status"],"new");
        }
        let progress=call("delivery_progress", V::Null);
        assert_eq!(progress["scheduled"],0);
        assert_eq!(progress["used"],0);
        assert!(call("claim_v3",V::Null).is_null());
    }

    #[test]
    fn undo_return_keeps_tasks_cancelled_after_restart() {
        let (dir, app, db, _day) = fixture();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        db.execute_batch("INSERT INTO assistant_jobs(session,kind,job,draft) VALUES('a','pool',1,'会话草稿');
            UPDATE jobs SET body='本地草稿' WHERE id=1;
            INSERT INTO plan_options VALUES(1,0);").unwrap();
        let batch = call("batch_preview", V::Null);
        call("batch_authorize", json!({"confirmed":true,"expected":batch}));
        let receipt=call("batch_skip",json!({"items":call("plan_rows",V::Null)}));
        assert_eq!(receipt["count"],2);
        assert_eq!(call("delivery_progress",V::Null)["ready"],0);
        drop(db);
        storage::initialize(dir.path()).unwrap();
        assert_eq!(call("delivery_progress",V::Null)["undo"],receipt);
        let restored=call("batch_undo_skip",receipt.clone());
        assert_eq!(restored.as_array().unwrap().len(),2);
        assert_eq!(call("session_jobs",json!({"session":"a"}))["drafts"]["1"],"会话草稿");
        assert_eq!(call("job_detail",json!({"id":1}))["body"],"本地草稿");
        assert_eq!(call("batch_preview",V::Null),batch);
        assert!(call("claim_v3",V::Null).is_null());
        assert!(call("delivery_progress",V::Null)["undo"].is_null());
        assert!(crate::run(&app,"batch_undo_skip",receipt).is_err());
    }

    #[test]
    fn undo_rejects_stale_and_conflicting_batches() {
        let (_dir, app, _db, _day) = fixture();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        let rows=call("plan_rows",V::Null);
        let first=call("batch_skip",json!({"items":[rows[0]]}));
        let second=call("batch_skip",json!({"items":[rows[1]]}));
        assert!(crate::run(&app,"batch_undo_skip",first).is_err());
        call("jobs", json!([{"key":"a","contacted":true}]));
        assert!(crate::run(&app,"batch_undo_skip",second).is_err());
        assert_eq!(call("delivery_progress",V::Null)["scheduled"],0);
    }

    #[test]
    fn undo_respects_daily_capacity_atomically() {
        let (_dir, app, db, day) = fixture();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        let receipt=call("batch_skip",json!({"items":call("plan_rows",V::Null)}));
        db.execute_batch("WITH RECURSIVE n(x) AS (SELECT 3 UNION ALL SELECT x+1 FROM n WHERE x<151)
            INSERT INTO jobs(job_key,url,title,company) SELECT x,'','mock','mock' FROM n;").unwrap();
        db.execute("INSERT INTO apply_plan_items(plan_id,job_id,scheduled_date,priority)
                    SELECT 'b',id,?,id FROM jobs WHERE id>2",[day]).unwrap();
        assert!(crate::run(&app,"batch_undo_skip",receipt).is_err());
        assert_eq!(call("delivery_progress",V::Null)["scheduled"],149);
        assert_eq!(call("delivery_progress",V::Null)["undo"]["count"],2);
    }

    #[test]
    fn cancel_rolls_back_when_an_item_is_claimed() {
        let (_dir, app, _db, day) = fixture();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        let batch = call("batch_preview", V::Null);
        call("batch_authorize", json!({"confirmed":true,"expected":batch}));
        let rows = call("plan_rows", V::Null);
        let request = json!({"items":[
          {"id":1,"item":1,"date":day,"task":rows[1]["task"]},
          {"id":2,"item":2,"date":day,"task":rows[0]["task"]}
        ]});
        assert_eq!(call("claim_v3",V::Null)["boss"],"b");
        assert!(crate::run(&app,"batch_skip",request).is_err());
        assert_eq!(call("job_detail",json!({"id":1}))["status"],"queued");
        assert_eq!(call("job_detail",json!({"id":2}))["status"],"sending");
        assert_eq!(call("delivery_progress", V::Null)["scheduled"],2);
    }

    #[test]
    fn return_ready_job_to_inbox() {
        let (_dir, app, db, _day) = fixture();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        db.execute_batch("INSERT INTO assistant_jobs(session,kind,job,draft) VALUES
            ('a','pool',1,'草稿'),('a','results',1,NULL),('b','pool',2,NULL);
            UPDATE jobs SET body='旧文案' WHERE id=1;").unwrap();
        let expected = call("batch_preview", V::Null);
        call("batch_authorize", json!({"confirmed":true,"expected":expected}));
        let back = json!({"item":1,"id":1});
        assert!(crate::run(&app, "batch_skip", json!({"item":1,"id":2})).is_err());
        call("batch_skip", back.clone());
        assert!(crate::run(&app, "batch_skip", back).is_err());
        assert_eq!(call("job_detail", json!({"id":1}))["status"], "new");
        assert_eq!(call("session_jobs", json!({"session":"a"}))["pool"], json!([]));
        assert_eq!(call("session_jobs", json!({"session":"a"}))["results"], json!([1]));
        let rows = call("plan_rows", V::Null);
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["id"], 2);
        let progress = call("delivery_progress", V::Null);
        assert_eq!(progress["ready"], 1);
        assert_eq!(progress["scheduled"], 1);
        assert_eq!(progress["used"], 1);
        let task = call("claim_v3", V::Null);
        assert_eq!(task["boss"], "b");
        let busy = json!({"item":2,"id":2});
        assert!(crate::run(&app, "batch_skip", busy.clone()).is_err());
        call("result", json!({"id":task["id"],"state":"review"}));
        assert!(crate::run(&app, "batch_skip", busy).is_err());
        assert_eq!(call("job_detail", json!({"id":2}))["status"], "review");
    }

    #[test]
    fn return_is_scoped_to_the_plan_session() {
        let (_dir, app, db, _day) = fixture();
        db.execute_batch("INSERT INTO assistant_jobs(session,kind,job,draft) VALUES
            ('a','pool',1,'我的文案'),('b','pool',1,'其他会话');
            UPDATE apply_plan_items SET greeting=NULL WHERE id=1;").unwrap();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        call("batch_skip", json!({"item":1,"id":1}));
        assert_eq!(call("session_jobs", json!({"session":"b"}))["pool"], json!([1]));
        assert_eq!(db.query_row("SELECT greeting FROM apply_plan_items WHERE id=1", [],
            |r|r.get::<_,String>(0)).unwrap(), "我的文案");
        assert_eq!(call("job_detail", json!({"id":1}))["status"], "new");
        call("jobs", json!([{"key":"b","contacted":true}]));
        assert!(crate::run(&app, "batch_skip", json!({"item":2,"id":2})).is_err());
        assert_eq!(call("job_detail", json!({"id":2}))["status"], "contacted");
    }

    #[test]
    fn attachment_and_rollover() {
        let (_dir, app, db, day) = fixture();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        db.execute(
            "UPDATE preferences SET image='mock',filename='mock.jpg'",
            [],
        )
        .unwrap();
        db.execute("INSERT INTO plan_options VALUES(1,1)", [])
            .unwrap();
        let batch = call("batch_preview", V::Null);
        assert_eq!(batch["image"], "mock");
        call(
            "batch_authorize",
            json!({"expected":batch,"confirmed":true}),
        );
        db.execute("UPDATE preferences SET image='changed'", [])
            .unwrap();
        assert_eq!(call("delivery_progress", V::Null)["ready"], 1);
        db.execute("UPDATE batch_tasks SET day=date(?,'-1 day')", [day])
            .unwrap();
        assert!(call("claim_v3", V::Null).is_null());
        assert_eq!(call("delivery_progress", V::Null)["ready"], 0);
        assert!(crate::run(
            &app,
            "agent_tool",
            json!({"name":"batch_authorize","session":"a","args":{}})
        )
        .is_err());
    }
    #[test]
    fn candidates_need_a_committed_plan_and_independent_authorization() {
        let (_dir, app, db, day) = fixture();
        db.execute("DELETE FROM apply_plan_items", []).unwrap();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        call("session_set_jobs", json!({"session":"a","kind":"pool","ids":[1,2]}));
        call("session_draft", json!({"session":"a","id":1,"body":"草稿"}));
        assert_eq!(call("plan_rows", V::Null), json!([]));
        assert_eq!(call("delivery_progress", V::Null)["scheduled"], 0);
        let mut input = json!({"session":"a","name":"create_apply_plan","request":"new",
            "args":{"daily":2,"start_date":day,"end_date":day,"rule":"selection",
            "target":{"job_ids":[2,1]},"reason":"测试","options":[{"job_id":2,"attach":true,"greeting":"定制"}]}});
        let proposed = call("agent_tool", input.clone());
        assert_eq!(proposed["rows"][0]["items"][0]["attach"], true);
        assert_eq!(proposed["rows"][0]["items"][0]["greeting"], "定制");
        assert_eq!(call("plan_rows", V::Null), json!([]));
        input["expected"] = proposed["expected"].clone();
        input["commit"] = json!(true);
        let mut changed = input.clone();
        changed["args"]["options"][0]["attach"] = json!(false);
        assert!(crate::run(&app,"agent_tool",changed).is_err());
        assert_eq!(call("plan_rows", V::Null), json!([]));
        call("agent_tool", input);
        call("session_draft", json!({"session":"a","id":2,"body":"修改候选草稿"}));
        let rows = call("plan_rows", V::Null);
        assert_eq!(rows[0]["body"], "定制");
        assert_eq!(rows[0]["attach"], true);
        assert_eq!(rows[1]["body"], "");
        assert_eq!(rows[1]["attach"], false);
        assert_eq!(call("delivery_progress",V::Null)["ready"], 0);
        assert!(call("claim_v3",V::Null).is_null());
    }

    #[test]
    fn ordered_agent_plan() {
        let (_dir, app, db, day) = fixture();
        db.execute("DELETE FROM apply_plan_items", []).unwrap();
        let call = |op, p| crate::run(&app, op, p).unwrap();
        call(
            "session_set_jobs",
            json!({"session":"a","kind":"pool","ids":[1,2]}),
        );
        let mut input = json!({"session":"a","name":"create_apply_plan","request":"new",
          "args":{"daily":150,"start_date":day,"end_date":day,"rule":"selection","target":{"job_ids":[2,1]},"reason":"用户排序","dry_run":false}});
        let proposed = call("agent_tool", input.clone());
        input["expected"] = proposed["expected"].clone();
        input["commit"] = json!(true);
        call("agent_tool", input);
        let batch = call("batch_preview", V::Null);
        assert_eq!(batch["rows"][0]["id"], 2);
        assert_eq!(batch["rows"][1]["id"], 1);
        assert!(call("claim_v3", V::Null).is_null());
        call(
            "batch_authorize",
            json!({"expected":batch,"confirmed":true}),
        );
        assert_eq!(call("claim_v3", V::Null)["boss"], "b");
    }
    #[test]
    fn upgrade_copy_without_authorization() {
        let old = tempfile::tempdir().unwrap();
        let copy = tempfile::tempdir().unwrap();
        let path = old.path().join("applyst.db");
        {
            let db = Connection::open(&path).unwrap();
            let previous = include_str!("../schema.sql")
                .split("-- A single local account")
                .next()
                .unwrap();
            db.execute_batch(previous).unwrap();
            db.execute_batch("DROP TABLE job_exchanges").unwrap();
            db.execute_batch("PRAGMA user_version=2;
              INSERT INTO jobs(job_key,title,url,company,recruiter_key) VALUES('x','A','test','B','hr');
              INSERT INTO delivery_queue(job_id,company,title,recruiter_key,confirmed_body,authorized_until)
              VALUES(1,'B','A','hr','mock',unixepoch()+90);").unwrap();
        }
        std::fs::copy(path, copy.path().join("applyst.db")).unwrap();
        let app = App {
            path: storage::initialize(copy.path()).unwrap(),
            key: String::new(),
        };
        for op in ["claim", "claim_v3"] {
            assert!(crate::run(&app, op, V::Null).unwrap().is_null())
        }
        assert_eq!(
            crate::run(&app, "plan_rows", V::Null).unwrap()[0]["status"],
            "queued"
        );
        let detail = || crate::run(&app, "job_detail", json!({"id":1})).unwrap();
        assert_eq!(detail()["exchanged"], false);
        crate::run(&app, "jobs", json!([{"key":"x","exchanged":true}])).unwrap();
        storage::initialize(copy.path()).unwrap();
        assert_eq!(detail()["exchanged"], true);
        assert_eq!(detail()["status"], "contacted");
        assert!(detail()["resumeSeen"].is_null());
        assert!(crate::run(&app, "claim_v3", V::Null).unwrap().is_null());
    }

    #[test]
    fn greeting_quota_tracks_external_usage_and_reserves_until_next_check() {
        let (_dir, app, db, day) = fixture();
        let call = |op,p| crate::run(&app,op,p).unwrap();
        let at:i64 = db.query_row("SELECT cast(unixepoch('subsec')*1000 AS INTEGER)",[],|r|r.get(0)).unwrap();
        let report = |used,at| call("greeting_usage",json!({"used":used,"at":at,"day":day}));
        assert!(call("delivery_progress",V::Null)["greetingUsed"].is_null());
        assert_eq!(report(148,at),true);
        assert_eq!(report(120,at+1),false);
        assert_eq!(report(149,at-1),false);
        assert_eq!(call("greeting_usage",json!({"day":"2000-01-01","at":at,"used":150})),false);
        let progress=call("delivery_progress",V::Null);
        assert_eq!(progress["occupied"],150);
        assert_eq!(progress["greetingRemaining"],2);
        db.execute("INSERT INTO jobs(job_key,title,url,company) VALUES('extra','模拟','','mock')",[]).unwrap();
        assert!(db.execute("INSERT INTO apply_plan_items(plan_id,job_id,scheduled_date,priority) VALUES('a',3,?,3)",[&day]).is_err());
        let batch=call("batch_preview",V::Null);
        call("batch_authorize",json!({"confirmed":true,"expected":batch}));
        assert_eq!(report(149,at+2),true);
        let task=call("claim_v3",V::Null);
        assert!(task["id"].is_number());
        assert_eq!(call("claim_v3",V::Null),V::Null);
        assert_eq!(call("delivery_progress",V::Null)["greetingUsed"],149);
        assert_eq!(report(150,at+3),true);
        assert_eq!(call("delivery_progress",V::Null)["exhausted"],true);
    }

    #[test]
    fn account_limit() {
        let (_dir, _app, db, day) = fixture();
        for n in 3..=151 {
            db.execute(
                "INSERT INTO jobs(job_key,title,url,company) VALUES(?,'test','','mock')",
                [n.to_string()],
            )
            .unwrap();
            let r=db.execute("INSERT INTO apply_plan_items(plan_id,job_id,scheduled_date,priority) VALUES('b',?,?,?)",params![n,day,n]);
            assert_eq!(r.is_ok(), n <= 150);
        }
    }
}
