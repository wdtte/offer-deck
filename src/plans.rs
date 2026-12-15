use super::*;

// A candidate belongs to a session. A delivery belongs to the account and appears once,
// even when the same job is a candidate in multiple conversations.
const ROWS:&str = "WITH work(job,session,item,day,priority,phase,greeting,task) AS (
 SELECT a.job,a.session,NULL,NULL,0,'candidate',a.draft,NULL
 FROM assistant_jobs a WHERE kind='pool'
 AND NOT EXISTS(SELECT 1 FROM apply_plan_items i JOIN apply_plans p ON p.id=i.plan_id
    WHERE i.job_id=a.job AND p.session=a.session AND i.status!='removed')
 UNION ALL
 SELECT i.job_id,p.session,i.id,i.scheduled_date,i.priority,
   CASE i.status WHEN 'done' THEN 'done' ELSE 'planned' END,coalesce(i.greeting,a.draft),NULL
 FROM apply_plan_items i JOIN apply_plans p ON p.id=i.plan_id
 LEFT JOIN assistant_jobs a ON a.session=p.session AND a.job=i.job_id AND a.kind='pool'
 WHERE i.status!='removed'
 UNION ALL
 SELECT q.job_id,p.session,i.id,i.scheduled_date,i.priority,q.state,q.confirmed_body,q.id
 FROM delivery_queue q LEFT JOIN apply_plan_items i ON i.id=q.item_id LEFT JOIN apply_plans p ON p.id=i.plan_id
 WHERE q.account_key='local' AND q.state!='cancelled'
)
SELECT json_object('id',j.id,'session',w.session,'source',s.title,'item',w.item,'date',w.day,
 'recruiterName',r.display_name,'recruiterRole',r.role,'activityLabel',coalesce(r.activity_label,'未知'),'title',j.title,'company',j.company,'salary',j.salary,'body',coalesce(w.greeting,j.body),'draft',j.body,
 'ready',j.recruiter_key IS NOT NULL,'authorized',j.status='queued' AND j.authorized_until>unixepoch(),'status',w.phase)
FROM work w JOIN inbox j ON j.id=w.job LEFT JOIN recruiter_activity r ON r.job_id=j.id LEFT JOIN assistant_sessions s ON s.id=w.session
WHERE (w.task=j.task OR (j.task IS NULL AND (j.status IN ('new','draft') OR w.phase='done')))
 AND (?1 IS NULL OR (j.id=?1 AND w.session=?2 AND w.item IS ?3 AND w.phase IN ('candidate','planned')))
ORDER BY CASE w.phase WHEN 'review' THEN 0 WHEN 'sending' THEN 1 WHEN 'queued' THEN 2
 WHEN 'planned' THEN 3 WHEN 'candidate' THEN 4 ELSE 5 END,w.day,w.priority,s.updated DESC,j.id DESC";

pub fn run(db: &Connection, op: &str, p: &V) -> ResultV {
    if op == "plan_rows" {
        return inbox::records(
            db.prepare(ROWS)?,
            params![None::<i64>, None::<String>, None::<i64>],
        );
    }
    let id = p["id"].as_i64().ok_or("请选择岗位")?;
    let session = p["session"].as_str().ok_or("缺少候选会话")?;
    let date = p["date"].as_str().ok_or("请填写计划日期")?;
    let body = p["body"].as_str().ok_or("缺少文案")?.trim();
    let tx = db.unchecked_transaction()?;
    agent::date(&tx, date)?;
    let rows = inbox::records(tx.prepare(ROWS)?, params![id, session, p["item"].as_i64()])?;
    let row = &rows[0];
    if row.is_null()
        || row["item"] != p["item"]
        || ["title", "company", "body", "draft", "date"]
            .iter()
            .any(|k| row[*k] != p["expected"][*k])
    {
        return Err("候选、排期或文案已变化，请关闭后重新核对".into());
    }
    let item = if let Some(item) = p["item"].as_i64() {
        if row["date"] != date {
            tx.execute("UPDATE apply_plans SET starts=?1,ends=?1 WHERE rule='manual' AND id=(SELECT plan_id FROM apply_plan_items WHERE id=?2)",params![date,item])?;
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
        item
    } else {
        let plan = uuid::Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO apply_plans VALUES(?1,?2,?3,?3,1,1,'manual','手动安排')",
            params![plan, session, date],
        )?;
        tx.execute("INSERT INTO apply_plan_items(plan_id,job_id,scheduled_date,priority,greeting) VALUES(?,?,?,1,?)",params![plan,id,date,body])?;
        tx.last_insert_rowid()
    };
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
    assert_eq!(rows[1]["body"], "候选草稿");
    assert!(crate::run(&app, "plan_enqueue", request(&rows[0], "test")).is_err());
    assert_eq!(call("plan_rows", V::Null)[0]["status"], "candidate");
    let draft = request(&rows[1], "第一版");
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
    assert_eq!(queued.as_array().unwrap().len(), 2);
    assert_eq!(queued[0]["date"], "2026-12-16");
    assert_eq!(queued[0]["status"], "queued");
    assert_eq!(call("claim", V::Null), V::Null);
    call("authorize", json!({"id":1}));
    storage::initialize(dir.path()).unwrap();
    assert_eq!(call("claim", V::Null), V::Null);
    call("authorize", json!({"id":1}));
    assert_eq!(call("claim", V::Null)["body"], "最终版");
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
