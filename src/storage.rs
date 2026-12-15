use super::*;
use std::path::Path;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SCHEMA: &str = include_str!("../schema.sql");
const VERSION: i64 = 2;

// Called after taking the single-instance port. Publish only a closed, checked database.
pub fn initialize(dir: &Path) -> Result<PathBuf> {
    let path = dir.join("applyst.db");
    if path.try_exists()? {
        let db = Connection::open(&path)?;
        if db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? != VERSION {
            return Err("不支持的 applyst.db 版本，已停止启动".into());
        }
        db.execute_batch(SCHEMA)?;
        let tx = db.unchecked_transaction()?;
        recover(&tx)?;
        tx.commit()?;
        return Ok(path);
    }
    let stage = tempfile::tempdir_in(dir)?;
    let file = stage.path().join("applyst.db");
    let db = Connection::open(&file)?;
    db.execute_batch(SCHEMA)?;
    let legacy = dir.join("data.db");
    let import = legacy.try_exists()?;
    if import {
        let mut uri = url::Url::from_file_path(legacy).map_err(|_| "无效的旧库路径")?;
        uri.set_query(Some("mode=ro"));
        db.execute("ATTACH DATABASE ? AS old", [uri.as_str()])?;
    }
    let tx = db.unchecked_transaction()?;
    if import {
        migrate(&tx)?;
    }
    recover(&tx)?;
    tx.execute(
        "INSERT INTO jobs_fts(jobs_fts) VALUES('integrity-check')",
        [],
    )?;
    let valid:bool = tx.query_row("SELECT NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)
        AND NOT EXISTS(SELECT 1 FROM jobs j LEFT JOIN jobs_fts f ON f.rowid=j.id WHERE f.rowid IS NULL)
        AND (SELECT count(*) FROM jobs)=(SELECT count(*) FROM jobs_fts)", [], |r|r.get(0))?;
    if !valid || tx.query_row("PRAGMA main.integrity_check", [], |r| r.get::<_, String>(0))? != "ok"
    {
        return Err("新数据库校验失败，已保留原库".into());
    }
    tx.pragma_update(None, "user_version", VERSION)?;
    tx.commit()?;
    if import {
        db.execute_batch("DETACH DATABASE old")?;
    }
    let busy: i64 = db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get(0))?;
    if busy != 0 {
        return Err("新库尚未完成写入".into());
    }
    db.close().map_err(|(_, e)| e)?;
    fs::hard_link(file, &path)?;
    Ok(path)
}

// A brand fragment alone is not proof of corruption (e.g. JBoss).
// Require a corresponding original skill on this same job before removing a variant.
pub fn dedup_skill_tags(db: &Connection, job: Option<i64>) -> rusqlite::Result<()> {
    let filter = if job.is_some() { "t.job_id=?1 AND" } else { "" };
    let sql = format!("SELECT t.job_id,t.tag FROM job_tags t JOIN jobs j ON j.id=t.job_id
        WHERE {filter} j.platform='boss' AND
        (t.tag LIKE '%boss%' OR t.tag LIKE '%直聘%' OR t.tag LIKE '%kanzhun%')");
    let mut query = db.prepare_cached(&sql)?;
    let rows = query.query_map(rusqlite::params_from_iter(job), |r| {
        Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?))
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut remove = db.prepare_cached("DELETE FROM job_tags WHERE job_id=?1 AND tag=?2
        AND EXISTS(SELECT 1 FROM job_tags WHERE job_id=?1 AND tag=?3)")?;
    for (id, tag) in rows {
        let mut skill = tag.to_ascii_lowercase();
        for marker in ["来自boss直聘", "boss直聘", "kanzhun", "直聘", "boss"] {
            skill = skill.replace(marker, "");
        }
        let skill = skill.trim();
        if skill.is_empty() || !skill.chars().any(|c| ('一'..='鿿').contains(&c)) {
            continue;
        }
        remove.execute(params![id,tag,skill])?;
    }
    Ok(())
}

fn recover(tx: &rusqlite::Transaction<'_>) -> Result<()> {
    agent::salary(tx, None)?;
    dedup_skill_tags(tx, None)?;
    agent::fts::upgrade(tx)?;
    agent::trace::upgrade(tx)?;
    tx.execute_batch("UPDATE delivery_queue SET authorized_until=0 WHERE authorized_until!=0 AND id NOT IN (SELECT task FROM batch_tasks);
        UPDATE delivery_queue SET state='review',result_detail='应用重启，请核实发送结果' WHERE state='sending';")?;
    crate::conversations::repair_thread_refs(tx)?;
    crate::conversations::bind_pending(tx)?;
    crate::conversations::reconcile(tx, None)?;
    Ok(())
}

fn migrate(db: &Connection) -> Result<()> {
    let has = |table: &str| {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM old.sqlite_schema WHERE type='table' AND name=?)",
            [table],
            |r| r.get::<_, bool>(0),
        )
    };
    // The old ALTER TABLE put experience in a different position on upgraded Macs.
    let experience: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('jobs','old') WHERE name='experience')",
        [],
        |r| r.get(0),
    )?;
    let columns = if experience {
        "id,platform,job_key,url,title,company,salary,location,experience,description,recruiter_key,collected_at,last_seen_at"
    } else {
        "id,platform,job_key,url,title,company,salary,location,description,recruiter_key,collected_at,last_seen_at"
    };
    db.execute(
        &format!("INSERT INTO jobs({columns}) SELECT {columns} FROM old.jobs"),
        [],
    )?;
    let missing: bool = db.query_row(
        &format!("SELECT EXISTS(SELECT {columns} FROM old.jobs EXCEPT SELECT {columns} FROM jobs)"),
        [],
        |r| r.get(0),
    )?;
    if missing {
        return Err("岗位校验失败".into());
    }
    for (table, sql) in [
        ("job_extra","UPDATE jobs SET contacted=e.contacted,analysis=e.analysis,checked=coalesce(e.checked,0) FROM old.job_extra e WHERE jobs.id=e.job_id"),
        ("browser_activity","UPDATE jobs SET first_seen=b.first_seen,resume_seen=b.resume_seen FROM old.browser_activity b WHERE jobs.id=b.job_id"),
        ("ignored","UPDATE jobs SET ignored=1 WHERE id IN (SELECT job_id FROM old.ignored)"),
        ("drafts","UPDATE jobs SET body=d.body,draft_updated_at=d.updated_at FROM old.drafts d WHERE jobs.id=d.job_id AND d.account_key='local'"),
        ("preferences","INSERT OR REPLACE INTO preferences(id,base,model,resume,image,filename) SELECT id,base,model,resume,image,filename FROM old.preferences"),
    ] {
        if has(table)? {
            db.execute(sql, [])?;
        }
    }
    for table in [
        "job_tags",
        "detail_requests",
        "company_logos",
        "model_keys",
        "assistant_sessions",
        "assistant_jobs",
        "assistant_receipts",
        "job_state",
        "job_enrichment",
        "result_sets",
        "apply_plans",
        "operation_log",
        "classification_rules",
        "classification_config",
        "agent_trace",
    ] {
        if has(table)? {
            let cols: String = db.query_row(
                "SELECT group_concat(name,',') FROM pragma_table_info(?,'main')",
                [table],
                |r| r.get(0),
            )?;
            db.execute(
                &format!(
                    "INSERT INTO {table}({cols}) SELECT {cols} FROM old.{table} ORDER BY rowid"
                ),
                [],
            )?;
        }
    }
    if has("apply_plan_items")? {
        db.execute(
            "INSERT INTO apply_plan_items(id,plan_id,job_id,scheduled_date,priority,status)
            SELECT id,plan_id,job_id,scheduled_date,priority,status FROM old.apply_plan_items",
            [],
        )?;
    }
    if has("deliveries")? {
        let dispatch = if has("dispatch")? {
            "old.dispatch"
        } else {
            "(SELECT NULL task,NULL title,NULL company,NULL image,NULL filename WHERE 0)"
        };
        db.execute(&format!("INSERT INTO delivery_queue(id,account_key,job_id,recruiter_key,confirmed_body,confirmed_at,state,claimed_at,finished_at,result_detail,title,company,image,filename)
            SELECT t.id,t.account_key,t.job_id,t.recruiter_key,t.confirmed_body,t.confirmed_at,t.state,t.claimed_at,t.finished_at,t.result_detail,
            coalesce(d.title,j.title),coalesce(d.company,j.company),coalesce(d.image,''),coalesce(d.filename,'')
            FROM old.deliveries t LEFT JOIN {dispatch} d ON d.task=t.id LEFT JOIN jobs j ON j.id=t.job_id"), [])?;
    }
    Ok(())
}

#[test]
fn old_queue_never_resumes() {
    let dir = tempfile::tempdir().unwrap();
    let old = Connection::open(dir.path().join("data.db")).unwrap();
    old.execute_batch("PRAGMA journal_mode=WAL;
        CREATE TABLE jobs(id INTEGER PRIMARY KEY,platform,job_key,url,title,company,salary,location,description,recruiter_key,collected_at,last_seen_at,experience);
        INSERT INTO jobs VALUES(7,'boss','k','url','标题','公司',NULL,NULL,'内容','hr','a','b','经验'),
                               (8,'boss','k2','url','标题','公司',NULL,NULL,'内容','hr','a','b','经验');
        CREATE TABLE drafts(account_key,job_id,body,updated_at);
        INSERT INTO drafts VALUES('local',7,'新草稿','time');
        CREATE TABLE deliveries(id,account_key,job_id,recruiter_key,confirmed_body,confirmed_at,state,claimed_at,finished_at,result_detail);
        INSERT INTO deliveries VALUES(25,'local',7,'hr','冻结','time','queued',NULL,NULL,NULL),
                                     (26,'local',8,'hr','已领取','time','sending','time',NULL,NULL);
        CREATE TABLE dispatch(task,company,title,image,filename,authorized_until);
        INSERT INTO dispatch VALUES(25,'公司','标题','image','demo',unixepoch()+90);").unwrap();
    let app = App {
        path: initialize(dir.path()).unwrap(),
        key: String::new(),
    };
    let call = |op, p| run(&app, op, p).unwrap();
    let job = call("job_detail", json!({"id":7}));
    assert_eq!(job["body"], "新草稿");
    assert_eq!(job["confirmed"], "冻结");
    assert_eq!(job["experience"], "经验");
    assert_eq!(job["authorized"], 0);
    assert_eq!(call("preview", json!({"id":25})), "image");
    assert_eq!(call("job_detail", json!({"id":8}))["status"], "review");
    assert_eq!(call("claim", V::Null), V::Null);
    assert!(run(&app, "authorize", json!({"id":25})).is_err());
    assert_eq!(
        old.query_row("SELECT state FROM deliveries WHERE id=26", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "sending"
    );
}

#[test]
fn failed_import_is_not_published() {
    let dir = tempfile::tempdir().unwrap();
    let old = Connection::open(dir.path().join("data.db")).unwrap();
    old.execute_batch("CREATE TABLE jobs(id); INSERT INTO jobs VALUES(1)")
        .unwrap();
    assert!(initialize(dir.path()).is_err());
    assert!(!dir.path().join("applyst.db").exists());
    assert_eq!(
        old.query_row("SELECT count(*) FROM jobs", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn skill_variants_require_an_original_on_the_same_job() {
    let dir = tempfile::tempdir().unwrap();
    let app = App { path: initialize(dir.path()).unwrap(), key: String::new() };
    let db = Connection::open(&app.path).unwrap();
    db.execute_batch("INSERT INTO jobs(job_key,title,company,url) VALUES('a','A','C',''),('b','B','D','');
        INSERT INTO job_tags VALUES(1,'风险'),(1,'风BOSS直聘险'),(1,'风直聘险'),
        (1,'效boss能'),(1,'JBoss'),(1,'BOSS直聘运营'),(2,'效能');").unwrap();
    drop(db);
    let copy = tempfile::tempdir().unwrap();
    std::fs::copy(&app.path,copy.path().join("applyst.db")).unwrap();
    let app = App { path: initialize(copy.path()).unwrap(), key: String::new() };
    let tags = || crate::run(&app,"job_detail",json!({"id":1})).unwrap()["tags"].clone();
    assert_eq!(tags().as_array().unwrap().len(),4);
    assert!(tags().as_array().unwrap().contains(&json!("效boss能")));
    for _ in 0..2 {
        crate::run(&app,"jobs",json!([{"key":"a","title":"A","tags":["效能","风Boss险","风来自BOSS直聘险","风kanzhun险"]}])).unwrap();
    }
    let result=tags();
    let tags=result.as_array().unwrap();
    assert_eq!(tags.len(),4);
    for expected in ["风险","效能","JBoss","BOSS直聘运营"] {
        assert!(tags.contains(&json!(expected)));
    }
}
