use super::*;
struct Fixture {
    _dir: tempfile::TempDir,
    app: crate::App,
    db: Connection,
}
impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let app = crate::App {
            path: dir.path().join("test.db"),
            key: String::new(),
        };
        let db = Connection::open(&app.path).unwrap();
        db.execute_batch(include_str!("../../schema.sql")).unwrap();
        for s in ["a", "b"] {
            crate::run(
                &app,
                "session_save",
                json!({"session":s,"title":"test","history":{"messages":[]}}),
            )
            .unwrap();
        }
        crate::run(&app,"jobs",json!([
    {"key":"ios","title":"iOS","salary":"25-30K·14薪","company":"A","location":"杭州","description":"使用 Swift","boss":"test"},
    {"key":"web","title":"Web","salary":"35.5K","company":"A","location":"杭州"},
    {"key":"java","title":"Java","salary":"200元/天","company":"B"}
    ])).unwrap();
        Self { _dir: dir, app, db }
    }
    fn read(&self, name: &str, args: V) -> V {
        run(&self.db, &json!({"session":"a","name":name,"args":args})).unwrap()
    }
    fn preview(&self, name: &str, args: V) -> V {
        let mut p = json!({"session":"a","name":name,"args":args,"request":uuid::Uuid::new_v4().to_string()});
        let r = run(&self.db, &p).unwrap();
        p["expected"] = r["expected"].clone();
        p["operation"] = r["operation"].clone();
        p["commit"] = json!(true);
        p
    }
    fn write(&self, name: &str, args: V) -> V {
        let p = self.preview(name, args);
        let r = run(&self.db, &p).unwrap();
        assert_eq!(r, run(&self.db, &p).unwrap());
        r
    }
}
#[test]
fn search_and_scope() {
    let f = Fixture::new();
    let r=f.read("search_jobs",json!({"filters":{"salary_min_gte":25,"keywords":["Swift"],"location":"杭州","collected_after":"2000-01-01"}}));
    assert_eq!(r["total"], 1);
    assert_eq!(r["rows"][0]["months"], 14);
    assert!(r["rows"][0].get("description").is_none());
    let key = json!({"result_set_id":r["result_set_id"]});
    assert!(run(
        &f.db,
        &json!({"session":"b","name":"show_results","args":key})
    )
    .is_err());
    assert_eq!(
        f.read("search_jobs", json!({"sort":"salary_min desc"}))["rows"][0]["id"],
        2
    );
    assert_eq!(f.read("show_results", key)["total"], 1);
    assert_eq!(
        f.read("get_job", json!({"id":1,"max_chars":2}))["description"],
        "使用"
    );
    assert_eq!(f.read("context", json!({}))["total"], 3);
    for g in ["company", "location", "salary", "status", "total"] {
        assert_eq!(f.read("aggregate_jobs", json!({"group_by":g}))["total"], 3)
    }
    assert_eq!(
        f.read("aggregate_jobs", json!({"group_by":"company"}))["groups"][0]["count"],
        2
    );
    assert_eq!(
        f.read(
            "aggregate_jobs",
            json!({"group_by":"total","filters":{"salary_min_gte":1}})
        )["total"],
        2
    );
}

#[test]
fn sync_status_only_counts_new_local_jobs_today() {
    let dir = tempfile::tempdir().unwrap();
    let app = crate::App {
        path: crate::storage::initialize(dir.path()).unwrap(),
        key: String::new(),
    };
    let call = |op, args| crate::run(&app, op, args).unwrap();
    let status = || call("agent_tool", json!({"session":"test","name":"sync_status","args":{}}));
    assert_eq!(status()["added"], 0);
    let jobs = json!([{"key":"a","title":"A"},{"key":"a","title":"A"},{"key":"b","title":"B"}]);
    call("jobs", jobs.clone());
    call("jobs", jobs.clone());
    assert_eq!(status()["added"], 2);
    let db = Connection::open(&app.path).unwrap();
    db.execute("UPDATE jobs SET collected_at=datetime(date('now','+8 hours'),'-8 hours','-1 second') WHERE job_key='a'",[]).unwrap();
    db.execute("UPDATE jobs SET collected_at=datetime(date('now','+8 hours'),'-8 hours') WHERE job_key='b'",[]).unwrap();
    call("jobs", jobs);
    let info = status();
    assert_eq!(info["added"], 1);
    assert!(info["active"].is_boolean());
    assert_eq!(info["day"].as_str().unwrap().len(), 10);
}
#[test]
fn writes_and_undo() {
    let f = Fixture::new();
    f.read("search_jobs", json!({}));
    let target = json!({"job_ids":[1]});
    let p = f.preview(
        "mark_jobs",
        json!({"status":"ignored","target":target,"reason":"不合适"}),
    );
    assert_eq!(f.read("context", json!({}))["counts"]["new"], 3);
    assert_eq!(run(&f.db, &p).unwrap()["changed"], 1);
    assert_eq!(f.read("context", json!({}))["counts"]["ignored"], 1);
    f.write("undo_last_operation", json!({}));
    assert_eq!(f.read("context", json!({}))["counts"]["new"], 3);
    f.write(
        "add_note",
        json!({"target":target,"reason":"补充","note":"备注"}),
    );
    f.write(
        "tag_jobs",
        json!({"target":target,"reason":"技能","tags":["A"]}),
    );
    f.write("enrich_jobs",json!({"target":target,"reason":"JD","items":[{"id":1,"tech_tags":["Swift"],"summary":"开发","evidence":"使用 Swift"}]}));
    assert_eq!(f.read("get_job", json!({"id":1}))["note"], "备注");
    assert_eq!(
        f.read("search_jobs", json!({"filters":{"tags":["Swift","A"]}}))["total"],
        1
    );
    let p = f.preview(
        "mark_jobs",
        json!({"status":"candidate","target":target,"reason":"匹配"}),
    );
    crate::run(
        &f.app,
        "jobs",
        json!([{"key":"ios","title":"iOS","description":"变更","salary":"面议"}]),
    )
    .unwrap();
    assert!(run(&f.db, &p).is_err());
    let d = f.read("get_job", json!({"id":1}));
    assert!(d["summary"].is_null() && d["salary_min"].is_null());
    f.write(
        "mark_jobs",
        json!({"target":target,"status":"applied","reason":"手动已投"}),
    );
    crate::run(&f.app, "save", json!({"id":1,"body":"test"})).unwrap();
    assert!(crate::run(&f.app, "confirm", json!({"id":1,"body":"test"})).is_err());
    assert_eq!(
        crate::run(&f.app, "ignore_many", json!({"ids":[1]})).unwrap(),
        0
    );
}
#[test]
fn plans() {
    let f = Fixture::new();
    let key = f.read("search_jobs", json!({}))["result_set_id"].clone();
    f.write("mark_jobs",json!({"target":{"result_set_id":key,"except_ids":[3]},"status":"candidate","reason":"符合"}));
    f.write("create_apply_plan",json!({"daily":1,"weekly":1,"start_date":"2026-12-01","end_date":"2026-12-10","rule":"salary","reason":"高薪"}));
    let r = f.read("get_plan", json!({}));
    assert_eq!(r["rows"][0]["id"], 2);
    assert_eq!(r["rows"][1]["scheduled_date"], "2026-12-08");
    f.write(
        "update_plan_item",
        json!({"item_id":r["rows"][0]["item_id"],"status":"done","reason":"完成"}),
    );
    assert_eq!(f.read("get_plan", json!({}))["rows"][0]["status"], "done");
    f.write("undo_last_operation", json!({}));
    f.write("undo_last_operation", json!({}));
    assert_eq!(f.read("context", json!({}))["counts"]["candidate"], 2);
}
#[test]
fn experience_and_title_filters() {
    let f = Fixture::new();
    assert!(run(&f.db,&json!({"session":"a","name":"run_readonly_sql","args":{"sql":"SELECT 1"}})).is_err());
    f.db.execute_batch("UPDATE jobs SET experience='1 - 3 年',description='高级项目' WHERE id=1;
        UPDATE jobs SET experience='经验不限' WHERE id=2;
        UPDATE jobs SET experience='3-5年' WHERE id=3;").unwrap();
    let filters = json!({"experiences":["1年以内","1-3年","经验不限"],"exclude_titles":["高级","资深"]});
    let hits = f.read("search_jobs",json!({"filters":filters}));
    assert_eq!(hits["total"],2);
    f.db.execute_batch("UPDATE jobs SET title='高级开发' WHERE id=1;
        UPDATE jobs SET title='资深工程师' WHERE id=2;
        UPDATE jobs SET experience='1年以内' WHERE id=3;").unwrap();
    assert_eq!(f.read("search_jobs",json!({"filters":filters}))["total"],1);
    assert_eq!(f.read("aggregate_jobs",json!({"filters":filters,"group_by":"experience"}))["total"],1);
}

// Run only against a disposable SQLite backup. Do not log user data.
#[test]
fn upgrade_copy() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("data.db");
    if let Some(source) = std::env::var_os("OFFER_DECK_TEST_BACKUP") {
        std::fs::copy(source, &path).unwrap();
    } else {
        let db = Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE jobs(id INTEGER PRIMARY KEY,platform,job_key,url,title,company,salary,location,description,recruiter_key,collected_at,last_seen_at);
          INSERT INTO jobs VALUES(41,'boss','old','test','demo','','20-30K·13薪',NULL,NULL,'hr','a','b');
          CREATE TABLE ignored(job_id INTEGER PRIMARY KEY);
          INSERT INTO ignored VALUES(41);").unwrap();
    }
    let old = Connection::open(&path).unwrap();
    let n = old.query_row("SELECT count(*) FROM jobs", [], |r| r.get::<_, usize>(0)).unwrap();
    for _ in 0..2 {
        let new = crate::storage::initialize(dir.path()).unwrap();
        assert_ne!(new,path);
        let db = Connection::open(new).unwrap();
        let count = || db.query_row("SELECT count(*) FROM jobs", [], |r| r.get::<_,usize>(0)).unwrap();
        if std::env::var_os("OFFER_DECK_TEST_BACKUP").is_none() {
            assert_eq!(db.query_row("SELECT status FROM inbox WHERE id=41",[],|r|r.get::<_,String>(0)).unwrap(),"ignored");
        }
        assert_eq!(old.query_row("PRAGMA user_version",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        let missing:usize=db.query_row("SELECT count(*) FROM assistant_sessions s,json_each(s.history,'$.traces') t WHERE json_array_length(t.value)>(SELECT count(*) FROM agent_trace a WHERE a.session=s.id AND a.turn=CAST(t.key AS INTEGER) AND a.kind='tool')",[],|r|r.get(0)).unwrap();
        assert_eq!(missing, 0);
        assert_eq!(
            db.query_row("SELECT count(*) FROM jobs_fts", [], |r| r
                .get::<_, usize>(0))
                .unwrap(),
            n
        );
        db.execute(
            "INSERT INTO jobs_fts(jobs_fts) VALUES('integrity-check')",
            [],
        )
        .unwrap();
        assert_eq!(count(), n);
        assert_eq!(
            db.query_row("SELECT count(*) FROM job_enrichment", [], |r| r
                .get::<_, usize>(0))
                .unwrap(),
            n
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| {
                r.get::<_, usize>(0)
            })
            .unwrap(),
            0
        );
    }
}

#[test]
fn configured_rules_and_tags() {
    let f = Fixture::new();
    let rules = json!({"rules":{"include":["*工程师*","*Developer"],"exclude":["*老师","*顾问"]}});
    rules::save(&f.db, &rules).unwrap();
    assert!(rules::save(&f.db, &json!({"rules":{"include":["[abc"],"exclude":[]}})).is_err());
    assert_eq!(rules::load(&f.db).unwrap(), rules);
    crate::run(&f.app,"jobs",json!([
 {"key":"eng","title":"后端工程师","tags":["Java","Spring"]},{"key":"teach","title":"工程师老师","tags":["JAVA"]},
 {"key":"sales","title":"工程师顾问"},{"key":"dev","title":"iOS developer"},{"key":"literal","title":"A_B%"},{"key":"other","title":"AABB"}
 ])).unwrap();
    let r = f.read("classify_jobs", json!({}));
    assert_eq!(r["total"], 2);
    assert_eq!(r["excluded"], 2);
    rules::save(&f.db, &json!({"rules":{"include":["A_B%"],"exclude":[]}})).unwrap();
    assert_eq!(f.read("classify_jobs", json!({}))["total"], 1);
    let key = r["result_set_id"].clone();
    f.write(
        "tag_jobs",
        json!({"target":{"result_set_id":key},"tags":["java"],"reason":"test"}),
    );
    let groups = f.read(
        "aggregate_jobs",
        json!({"group_by":"tags","result_set_id":key}),
    );
    assert_eq!(groups["total"], 2);
    assert_eq!(groups["groups"][0]["count"], 2);
    assert_eq!(groups["groups"].as_array().unwrap().len(), 2);
    assert_eq!(
        f.read("aggregate_jobs", json!({"group_by":"tags"}))["groups"][0]["count"],
        3
    );
    assert!(run(
        &f.db,
        &json!({"name":"classify_jobs","session":"a","args":{"rule":"未定义"}})
    )
    .is_err());
}

#[test]
fn preview_and_guardrails() {
    let f = Fixture::new();
    f.read("search_jobs", json!({}));
    let target = json!({"job_ids":[1,2]});
    let args = json!({"target":target,"status":"candidate","reason":"偏好","dry_run":true});
    let dry = f.preview("mark_jobs", args.clone());
    assert!(run(&f.db, &dry).is_err());
    assert_eq!(f.read("context", json!({}))["counts"]["new"], 3);
    let mut guarded = args;
    guarded["dry_run"] = json!(false);
    let p = f.preview("mark_jobs", guarded);
    crate::run(&f.app, "jobs", json!([{"key":"web","contacted":true}])).unwrap();
    assert!(run(&f.db, &p).is_err());
    assert_eq!(f.read("context", json!({}))["counts"]["new"], 2);
    assert_eq!(
        f.db.query_row("SELECT count(*) FROM operation_log", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        0
    );
    let proposal = json!({"name":"mark_jobs","session":"b","args":{"target":target,"status":"ignored","reason":"test"},"request":"bad"});
    assert!(run(&f.db, &proposal).is_err());
}

#[test]
fn schedule_limits() {
    let f = Fixture::new();
    f.read("search_jobs", json!({}));
    f.write(
        "mark_jobs",
        json!({"target":{"result_set_id":"results"},"status":"candidate","reason":"符合"}),
    );
    let mut p = json!({"session":"a","name":"create_apply_plan","request":"plan","args":{"start_date":"2026-01-01","end_date":"2026-01-02","daily":1,"rule":"selection","reason":"test"}});
    assert!(run(&f.db, &p).is_err());
    p["args"]["end_date"] = json!("2026-01-04");
    f.write("create_apply_plan", p["args"].clone());
    let row = f.read("get_plan", json!({}))["rows"][0].clone();
    for date in ["2026-01-02", "2026-01-10", "2026-02-30"] {
        let bad = json!({"session":"a","name":"update_plan_item","request":"change","args":{"item_id":row["item_id"],"scheduled_date":date,"reason":"test"}});
        assert!(run(&f.db, &bad).is_err(), "{date}");
    }
    assert_eq!(f.read("get_plan", json!({}))["rows"][0], row);
}

#[test]
fn glob_patterns_and_legacy() {
    let f = Fixture::new();
    f.db.execute_batch(r#"INSERT INTO classification_rules VALUES('legacy','["i?S"]','[]')"#)
        .unwrap();
    let classify = || {
        f.read("classify_jobs", json!({}))["total"]
            .as_u64()
            .unwrap()
    };
    assert_eq!(classify(), 0); // '?' used to be literal.
    let config = |include: V, exclude: V| {
        rules::save(
            &f.db,
            &json!({"rules":{"include":include,"exclude":exclude}}),
        )
        .unwrap()
    };
    config(json!([]), json!(["*eb"]));
    assert_eq!(classify(), 2);
    config(json!(["i?S", "[WJ]*"]), json!(["[^IW]*"]));
    assert_eq!(classify(), 2);
    config(json!(["[a-z]ava"]), json!([]));
    assert_eq!(classify(), 1);
    config(json!([]), json!([]));
    assert_eq!(classify(), 3);
}

#[test]
fn full_text_relevance_and_filters() {
    let f = Fixture::new();
    crate::run(&f.app,"jobs",json!([
      {"key":"eng","title":"后端工程师","location":"杭州","salary":"24-30K","description":"使用 C++"},
      {"key":"tag","title":"研发","tags":["后端"],"location":"上海","salary":"35K","description":"C# .NET"},
      {"key":"firm","title":"技术","company":"后端","description":"Node.js"},
      {"key":"jd","title":"系统","description":"后端","salary":"30K"},
      {"key":"alg","title":"推荐算法工程师","company":"示例","description":"算法工程师"}
    ])).unwrap();
    let search = |q: &str| {
        f.read(
            "search_jobs",
            json!({"query":q,"sort":"relevance","limit":1}),
        )
    };
    let r = search("后端");
    assert_eq!(r["total"], 4);
    assert_eq!(
        r["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["id"].as_i64().unwrap())
            .collect::<Vec<_>>(),
        vec![4, 5, 6, 7]
    );
    assert_eq!(
        f.read("show_results", json!({"result_set_id":r["result_set_id"]}))["rows"],
        r["rows"]
    );
    for (q, id) in [
        ("C++", 4),
        ("Ｃ＃", 5),
        (".NET", 5),
        ("node.JS", 6),
        ("算法", 8),
    ] {
        let hit = search(q);
        assert_eq!(hit["total"], 1, "{q}");
        assert_eq!(hit["rows"][0]["id"], id);
    }
    assert_eq!(search("后端 算法")["total"], 5);
    assert_eq!(search("\" OR description:* NOT (")["total"], 0);
    let hit=f.read("search_jobs",json!({"query":"后端 算法","filters":{"location":"上海","salary_min_gte":30,"keywords":[".NET","C#"],"exclude":["实习"],"tags":["后端"],"status":["new"]},"limit":1}));
    assert_eq!(hit["total"], 1);
    assert_eq!(hit["rows"][0]["id"], 5);
    assert_eq!(
        f.read(
            "search_jobs",
            json!({"query":"后端","sort":"salary_min desc"})
        )["rows"][0]["id"],
        5
    );
    assert_eq!(f.read("search_jobs",json!({"query":"后端","filters":{"exclude":["研发"]},"result_set_id":hit["result_set_id"]}))["total"],0);
}

#[test]
fn incremental_fts_and_rebuild() {
    let f = Fixture::new();
    let count = |q: &str| {
        f.read("search_jobs", json!({"query":q}))["total"]
            .as_i64()
            .unwrap()
    };
    assert_eq!(count("Swift"), 1);
    f.db.execute("UPDATE jobs SET last_seen_at='2020-01-01' WHERE id=1", [])
        .unwrap();
    assert_eq!(
        f.db.query_row("SELECT count(*) FROM jobs_fts_dirty", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        0
    );
    crate::run(
        &f.app,
        "jobs",
        json!([{"key":"ios","title":"前端开发","tags":["移动端"],"description":"使用 React"}]),
    )
    .unwrap();
    assert_eq!(count("Swift"), 0);
    assert_eq!(count("iOS"), 0);
    assert_eq!(count("移动端"), 1);
    assert_eq!(count("React"), 1);
    let target = json!({"job_ids":[1]});
    f.write(
        "tag_jobs",
        json!({"target":target,"tags":["GraphQL"],"reason":"人工"}),
    );
    assert_eq!(count("GraphQL"), 1);
    f.write("undo_last_operation", json!({}));
    assert_eq!(count("GraphQL"), 0);
    count("React");
    f.write("enrich_jobs",json!({"target":target,"items":[{"id":1,"tech_tags":["TypeScript"],"evidence":"使用 React"}],"reason":"test"}));
    assert_eq!(count("TypeScript"), 1);
    let tx = f.db.unchecked_transaction().unwrap();
    tx.execute("UPDATE jobs SET title='rollback' WHERE id=1", [])
        .unwrap();
    fts::flush(&tx).unwrap();
    tx.rollback().unwrap();
    assert_eq!(count("rollback"), 0);
    f.db.execute_batch(
        "DELETE FROM jobs_fts; INSERT OR REPLACE INTO jobs_fts_version VALUES(1,'old');",
    )
    .unwrap();
    let tx = f.db.unchecked_transaction().unwrap();
    fts::upgrade(&tx).unwrap();
    tx.commit().unwrap();
    assert_eq!(count("TypeScript"), 1);
    f.db.execute("DELETE FROM jobs WHERE id=1", []).unwrap();
    assert_eq!(
        f.db.query_row("SELECT count(*) FROM jobs_fts WHERE rowid=1", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}
