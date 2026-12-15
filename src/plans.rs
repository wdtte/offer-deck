use super::*;

// A candidate belongs to a session. A delivery belongs to the account and appears once,
// even when the same job is a candidate in multiple conversations.
const ROWS:&str = "WITH work(job,session,item,day,priority,phase,greeting,task) AS (
 SELECT i.job_id,p.session,i.id,i.scheduled_date,i.priority,
   CASE i.status WHEN 'removed' THEN 'cancelled' WHEN 'done' THEN 'done' ELSE 'planned' END,coalesce(i.greeting,a.draft),NULL
 FROM apply_plan_items i JOIN apply_plans p ON p.id=i.plan_id
 LEFT JOIN assistant_jobs a ON a.session=p.session AND a.job=i.job_id AND a.kind='pool'
 WHERE i.status!='removed' OR i.id IN (SELECT item FROM plan_skips)
 UNION ALL
 SELECT q.job_id,p.session,i.id,i.scheduled_date,i.priority,q.state,q.confirmed_body,q.id
 FROM delivery_queue q LEFT JOIN apply_plan_items i ON i.id=q.item_id LEFT JOIN apply_plans p ON p.id=i.plan_id
 WHERE q.account_key='local' AND q.state!='cancelled'
 UNION ALL
 SELECT q.job_id,p.session,i.id,b.day,i.priority,o.outcome,q.confirmed_body,q.id
 FROM delivery_outcomes o JOIN delivery_queue q ON q.id=o.task JOIN batch_tasks b ON b.task=q.id
 LEFT JOIN apply_plan_items i ON i.id=q.item_id LEFT JOIN apply_plans p ON p.id=i.plan_id
 WHERE NOT EXISTS(SELECT 1 FROM delivery_resets WHERE task=q.id)
)
SELECT json_object('id',j.id,'session',w.session,'source',s.title,'item',w.item,'date',w.day,
 'resettable',json(CASE WHEN w.phase='failed' AND w.task IN (SELECT task FROM resettable_failures) THEN 'true' ELSE 'false' END),
 'recruiterName',r.display_name,'recruiterRole',r.role,'activityLabel',coalesce(r.activity_label,'未知'),'title',j.title,'company',j.company,'salary',j.salary,'body',CASE WHEN bt.use_default THEN '' ELSE coalesce(w.greeting,j.body,'') END,'draft',j.body,
 'ready',j.recruiter_key IS NOT NULL,'authorized',j.status='queued' AND j.authorized_until>unixepoch(),'status',CASE WHEN w.phase='queued' AND bt.task IS NOT NULL THEN 'ready'
 WHEN w.phase='planned' AND w.day<date('now','+8 hours') THEN 'expired' ELSE w.phase END,
 'task',w.task,'priority',w.priority,
 'executedAt',(SELECT datetime(claimed_at,'+8 hours') FROM delivery_queue WHERE id=w.task),'result',(SELECT result_detail FROM delivery_queue WHERE id=w.task),'stages',bt.stages,'attach',json(CASE WHEN o.attach THEN 'true' ELSE 'false' END))
FROM work w LEFT JOIN batch_tasks bt ON bt.task=w.task LEFT JOIN plan_options o ON o.item=w.item JOIN inbox j ON j.id=w.job LEFT JOIN recruiter_activity r ON r.job_id=j.id LEFT JOIN assistant_sessions s ON s.id=w.session
WHERE (w.task=j.task OR w.phase IN ('failed','contacted') OR (j.task IS NULL AND (j.status IN ('new','draft') OR w.phase IN ('done','cancelled'))))
 AND (?1 IS NULL OR (j.id=?1 AND w.session=?2 AND w.item=?3 AND w.phase='planned'))
ORDER BY CASE w.phase WHEN 'review' THEN 0 WHEN 'sending' THEN 1 WHEN 'queued' THEN 2
 WHEN 'planned' THEN 3 ELSE 5 END,w.day,w.priority,w.item,s.updated DESC,j.id DESC";

pub fn run(db: &Connection, op: &str, p: &V) -> ResultV {
    if op == "plan_rows" {
        return inbox::records(
            db.prepare(ROWS)?,
            params![None::<i64>, None::<String>, None::<i64>],
        );
    }
    let id = p["id"].as_i64().ok_or("请选择岗位")?;
    let session = p["session"].as_str().ok_or("缺少计划会话")?;
    let item = p["item"].as_i64().ok_or("请先从候选制定投递计划")?;
    let date = p["date"].as_str().ok_or("请填写计划日期")?;
    let body = p["body"].as_str().ok_or("缺少文案")?.trim();
    let tx = db.unchecked_transaction()?;
    agent::date(&tx, date)?;
    let rows = inbox::records(tx.prepare(ROWS)?, params![id, session, item])?;
    let row = &rows[0];
    if row.is_null()
        || row["item"] != p["item"]
        || (p["expected"]["attach"].is_boolean() && row["attach"] != p["expected"]["attach"])
        || ["title", "company", "body", "draft", "date"]
            .iter()
            .any(|k| row[*k] != p["expected"][*k])
    {
        return Err("排期或文案已变化，请关闭后重新核对".into());
    }
    if row["date"] != date {
        tx.execute("UPDATE apply_plans SET starts=min(starts,?1),ends=max(ends,?1) WHERE id=(SELECT plan_id FROM apply_plan_items WHERE id=?2)",params![date,item])?;
        agent::changes::update_item(
            &tx,
            session,
            &json!({"item_id":item,"scheduled_date":date}),
        )?;
    }
    tx.execute(
        "UPDATE apply_plan_items SET greeting=? WHERE id=?",
        params![body, item],
    )?;
    if let Some(attach) = p["attach"].as_bool() {
        tx.execute("INSERT OR REPLACE INTO plan_options(item,attach) VALUES(?,?)",params![item,attach])?;
    }
    if op == "plan_enqueue" {
        tx.execute(
            "UPDATE jobs SET body=?,draft_updated_at=CURRENT_TIMESTAMP WHERE id=?",
            params![body, id],
        )?;
        enqueue(&tx, id, body, false, Some(item))?;
    }
    tx.commit()?;
    Ok(json!(true))
}

pub fn enqueue(db: &Connection, id: i64, body: &str, attach: bool, item: Option<i64>) -> ResultV {
    let n=db.execute("INSERT INTO delivery_queue(job_id,item_id,recruiter_key,confirmed_body,title,company,image,filename)
        SELECT j.id,?1,j.recruiter_key,j.body,j.title,j.company,iif(?2,p.image,''),iif(?2,p.filename,'')
        FROM inbox j JOIN preferences p ON p.id=1
        WHERE j.id=?3 AND j.status='draft' AND j.body=?4 AND j.platform='boss' AND trim(j.recruiter_key)!=''
        AND (NOT ?2 OR p.image!='')",params![item,attach,id,body])?;
    if n != 1 {
        return Err("无法加入待投递，请核对沟通状态、招聘者、草稿和附件".into());
    }
    Ok(json!(true))
}

#[test]
fn candidate_to_delivery() {
    let dir = tempfile::tempdir().unwrap();
    let app = App {
        path: storage::initialize(dir.path()).unwrap(),
        key: String::new(),
    };
    let call = |op, p| crate::run(&app, op, p).unwrap();
    call(
        "jobs",
        json!([{"key":"demo","title":"开发","company":"A","boss":"hr"},{"key":"missing","title":"设计"}]),
    );
    call(
        "session_save",
        json!({"session":"s","title":"demo","history":{"messages":[]}}),
    );
    call(
        "session_set_jobs",
        json!({"session":"s","kind":"pool","ids":[1,2]}),
    );
    call(
        "session_draft",
        json!({"session":"s","id":1,"body":"候选草稿"}),
    );
    let request = |row: &V, body: &str| json!({"session":row["session"],"id":row["id"],"item":row["item"],"date":"2026-12-15","body":body,"expected":row});
    let rows = call("plan_rows", V::Null);
    assert_eq!(rows, json!([]));
    for op in ["plan_save","plan_enqueue"] {
        assert!(crate::run(&app, op, json!({"session":"s","id":1,"date":"2026-12-15","body":"test"})).is_err());
    }
    let mut args = json!({"session":"s","request":"test","name":"create_apply_plan",
        "args":{"daily":1,"start_date":"2026-12-15","end_date":"2026-12-15","rule":"selection",
        "target":{"job_ids":[1]},"options":[{"job_id":1,"use_draft":true}],"reason":"测试"}});
    args["expected"] = call("agent_tool", args.clone())["expected"].clone();
    assert_eq!(call("plan_rows", V::Null), json!([]));
    args["commit"] = json!(true);
    call("agent_tool", args);
    let rows = call("plan_rows", V::Null);
    assert_eq!(rows[0]["body"], "候选草稿");
    let draft = request(&rows[0], "第一版");
    call("plan_save", draft.clone());
    assert!(crate::run(&app, "plan_enqueue", draft).is_err());
    let planned = call("plan_rows", V::Null)[0].clone();
    assert_eq!(planned["status"], "planned");
    assert_eq!(planned["body"], "第一版");
    let mut edit = request(&planned, "最终版");
    edit["date"] = json!("2026-12-16");
    call("plan_enqueue", edit.clone());
    assert!(crate::run(&app, "plan_enqueue", edit).is_err());
    let queued = call("plan_rows", V::Null);
    assert_eq!(queued.as_array().unwrap().len(), 1);
    assert_eq!(queued[0]["date"], "2026-12-16");
    assert_eq!(queued[0]["status"], "queued");
    assert_eq!(call("claim", V::Null), V::Null);
    assert!(crate::run(&app,"authorize",json!({"id":1})).is_err());
    storage::initialize(dir.path()).unwrap();
    assert_eq!(call("claim_v3", V::Null), V::Null);
    Connection::open(&app.path).unwrap().execute("UPDATE delivery_queue SET state='sending' WHERE id=1",[]).unwrap();
    storage::initialize(dir.path()).unwrap();
    assert_eq!(call("plan_rows", V::Null)[0]["status"], "review");
    assert_eq!(call("claim", V::Null), V::Null);
    call("sent", json!({"id":1}));
    let plan = call(
        "agent_tool",
        json!({"session":"s","name":"get_plan","args":{}}),
    );
    assert_eq!(plan["rows"][0]["status"], "done");
    call("session_delete", json!({"session":"s"}));
    assert_eq!(call("plan_rows", V::Null)[0]["status"], "sent");
}
