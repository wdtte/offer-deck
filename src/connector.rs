use super::*;
use objc2_app_kit::NSWorkspace;
use objc2_foundation::{NSString, NSURL};
use std::time::Instant;

#[derive(Default)]
struct Link {
    ticket: Option<(String, Instant)>,
    heartbeat: Option<Instant>,
    version: Option<String>,
}
static LINK: Mutex<Link> = Mutex::new(Link {
    ticket: None,
    heartbeat: None,
    version: None,
});

impl Link {
    fn pairing(&self) -> bool {
        self.ticket
            .as_ref()
            .is_some_and(|(_, at)| at.elapsed() < Duration::from_secs(300))
    }
    fn redeem(&mut self, token: &str) -> bool {
        if !self.pairing() || !self.ticket.as_ref().is_some_and(|(key, _)| key == token) {
            return false;
        }
        self.ticket = None;
        true
    }
    fn connected(&self) -> bool {
        self.heartbeat
            .is_some_and(|at| at.elapsed() < Duration::from_secs(90))
    }
}

pub fn event(db: &Connection, source: &str, object: &str, reason: &str, warning: bool, message: &str) -> rusqlite::Result<()> {
    db.execute("INSERT INTO connector_events(source,object,reason,kind,message,first_ms,last_ms)
        VALUES(?,?,?,?,?,unixepoch('subsec')*1000,unixepoch('subsec')*1000)
        ON CONFLICT(source,object,reason,kind) DO UPDATE SET
        last_ms=excluded.last_ms,message=excluded.message,occurrences=occurrences+1",
        params![source,object,reason,if warning {"Warning"} else {"Normal"},message])?;
    Ok(())
}

pub fn extension_event(db: &Connection, p: &V) -> ResultV {
    let (object,reason,warning,message) = match p["action"].as_str().unwrap_or("") {
        "scheduled" => ("求职意向","定时采集",false,"已启动每 3 小时一次的推荐采集"),
        "scan" => ("求职意向","列表扫描",false,"已读取当前求职意向的推荐岗位"),
        "blocked" => ("推荐采集","采集中止",true,"请检查专窗、登录和访问状态"),
        "opened" => ("浏览器专窗","已创建",false,"后台专窗已打开"),
        "restored" => ("浏览器专窗","已恢复",false,"已恢复同步页面"),
        "closed" => ("浏览器专窗","已关闭",false,"等待重新连接"),
        "startup" => ("沟通记录","启动全量同步",false,"正在逐页读取沟通过的岗位"),
        "contactSummary" => {
            let seen=p["seen"].as_u64().ok_or("缺少沟通记录数量")?;
            let imported=p["imported"].as_u64().filter(|n| *n<=seen).ok_or("岗位数无效")?;
            let usage=if p["verified"]==true {"今日用量已核对"} else {"今日用量未核实"};
            let total=p["total"].as_u64().unwrap_or(seen);
            let incomplete=seen!=imported;
            event(db,"扩展","沟通状态",if incomplete {"岗位未齐"} else {"核对完成"},incomplete,
                &format!("平台累计 {total} 个岗位，本次分页可见 {seen} 个，已确认入库 {imported} 个，{usage}"))?;
            return Ok(json!(true))
        }
        "contacts" => ("沟通状态","核对完成",false,"已读取沟通过的岗位列表"),
        "contactFailed" => {
            let cause=match p["code"].as_str().unwrap_or("") {
                "connect"=>"连接桌面端失败", "navigate"=>"打开分页失败", "load"=>"网页加载超时",
                "extract"=>"页面读取失败", "unstable"=>"列表内容持续变化", "structure"=>"未识别列表或总数",
                "page"=>"当前页码缺失或不符", "cards"=>"岗位行数与编号数不符", "pager"=>"末页与分页控件不符",
                "duplicate"=>"分页重复或数量越界", "total"=>"累计总数变化", "save"=>"岗位提交或回执失败",
                "summary"=>"汇总阶段失败", "closed"=>"专窗已关闭", "restricted"=>"访问受限",
                "login"=>"登录或验证提示", "changed"=>"标签页变化或跳转", "limit"=>"达到分页上限",
                "short"=>"末页岗位编号不全", _=>"原因未知，请检查扩展版本",
            };
            let mode=match p["mode"].as_str() {
                Some("startup")=>"启动",Some("auto")=>"自动",Some("manual")=>"手动",_=>"扩展"
            };
            let number=|key:&str| p[key].as_u64().map(|v|v.to_string()).unwrap_or_else(||"未知".into());
            let detail=format!("{mode}核对 · {cause}，第 {} 页，已提交 {}，平台累计 {}，本页采样 {} 次，耗时 {} ms",
                number("page"),number("seen"),number("total"),number("samples"),number("elapsed"));
            let tx=db.unchecked_transaction()?;
            event(&tx,"扩展","沟通状态","核对中止",true,&detail)?;
            log(&tx,"warning","沟通核对中止",&detail)?;
            tx.commit()?;
            return Ok(json!(true))
        }
        "detail" => ("岗位详情","已补采",false,"已提交岗位详情"),
        "detailFailed" => ("岗位详情","补采中止",true,"未能读取岗位详情"),
        "positionMissing" => ("会话岗位","未读取到岗位卡片",true,"已保存会话，选中会话未返回岗位标题"),
        "positionControl" => ("会话岗位","职位入口未确认",true,"未找到可安全打开的唯一职位入口"),
        "reverseFailed" => ("会话岗位","详情未确认",true,"已保留会话，未找到可核对的岗位详情"),
        "chat" => ("私信","开始同步",false,"正在读取会话列表"),
        "lookup" => ("岗位搜索","搜索完成",false,"已读取搜索结果"),
        "lookupFailed" => ("岗位搜索","搜索中止",true,"未能读取搜索结果"),
        "claim" => ("投递队列","已领取",false,"已领取授权任务"),
        _ => return Err("未知扩展事件".into()),
    };
    event(db,"扩展",object,reason,warning,message)?;
    Ok(json!(true))
}

fn events(db: &Connection) -> ResultV {
    inbox::records(db.prepare("SELECT json_object('id',id,'type',kind,'object',object,'reason',reason,
        'source',source,'message',message,'count',occurrences,'first',first_ms,'last',last_ms)
        FROM connector_events ORDER BY last_ms DESC,id DESC")?,[])
}

pub fn log(db: &Connection, level: &str, task: &str, detail: &str) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO extension_log(level,task,detail) VALUES(?,?,?)",
        params![level, task, detail],
    )?;
    Ok(())
}

fn directory(app: &App) -> PathBuf {
    app.path.with_file_name("Applyst-extension")
}

// Bundle only release files, never local reload markers or an existing pairing code.
fn prepare(app: &App, link: &mut Link) -> std::io::Result<()> {
    let dir = directory(app);
    fs::create_dir_all(dir.join("icons"))?;
    macro_rules! bundle {
        ($($file:literal),+) => { $(fs::write(dir.join($file),include_bytes!(concat!("../extension/",$file)))?;)+ };
    }
    bundle!(
        "manifest.json",
        "worker.js",
        "hook.js",
        "collect.js",
        "popup.js",
        "popup.html",
        "icons/icon-16.png",
        "icons/icon-32.png",
        "icons/icon-48.png",
        "icons/icon-128.png"
    );
    let ticket = uuid::Uuid::new_v4().to_string();
    fs::write(dir.join("pair.json"), json!({"ticket":ticket}).to_string())?;
    link.ticket = Some((ticket, Instant::now()));
    Ok(())
}

pub fn pair(app: &App, token: &str) -> Option<V> {
    let mut link = LINK.lock().unwrap();
    if !link.redeem(token) {
        return None;
    }
    let _ = fs::remove_file(directory(app).join("pair.json"));
    Some(json!({"token":app.key}))
}

// Only authenticated extension activity counts. CLI health checks have no version.
pub fn heartbeat(app: &App, version: Option<&str>) {
    let mut link = LINK.lock().unwrap();
    let new = !link.connected();
    if let Some(v) = version.filter(|s| {
        !s.is_empty() && s.len() <= 24 && s.bytes().all(|c| c.is_ascii_digit() || c == b'.')
    }) {
        link.version = Some(v.to_owned());
    }
    link.heartbeat = Some(Instant::now());
    drop(link);
    if new {
        if let Ok(db) = Connection::open(&app.path) {
            let _ = log(&db, "success", "浏览器连接", "已收到扩展回执");
        }
    }
}

fn browser() -> Option<String> {
    let url = NSURL::URLWithString(&NSString::from_str("https://example.invalid/"))?;
    let app = NSWorkspace::sharedWorkspace().URLForApplicationToOpenURL(&url)?;
    Some(
        app.lastPathComponent()?
            .to_string()
            .trim_end_matches(".app")
            .to_owned(),
    )
}

pub fn snapshot(app: &App, db: &Connection, action: &str) -> ResultV {
    match action {
        "install" => {
            prepare(app, &mut LINK.lock().unwrap())?;
            if !Command::new("open")
                .args(["-a", "Google Chrome", "chrome://extensions/"])
                .status()?
                .success()
            {
                return Err("无法打开 Google Chrome，请检查是否已安装".into());
            }
            if !Command::new("open")
                .arg("-R")
                .arg(directory(app))
                .status()?
                .success()
            {
                return Err("无法在 Finder 中显示扩展目录".into());
            }
            log(db, "info", "扩展安装", "已准备扩展，等待 Chrome 加载")?;
        }
        "refresh" => {}
        _ => return Err("未知连接操作".into()),
    }
    let mut logs = inbox::records(
        db.prepare(
            "SELECT json_object('id',id,'time',time,'level',level,'task',task,'detail',detail)
        FROM extension_log ORDER BY id DESC LIMIT 100",
        )?,
        [],
    )?;
    for entry in logs.as_array_mut().ok_or("工作日志格式错误")? {
        if entry["task"] == "岗位同步" {
            // Older entries contain only a plain-text summary.
            if let Ok(titles) = serde_json::from_str::<Vec<String>>(entry["detail"].as_str().unwrap_or("")) {
                entry["detail"] = json!(format!("同步 {} 个岗位", titles.len()));
                entry["titles"] = json!(titles);
            }
        }
    }
    let events = events(db)?;
    let browser = browser();
    let link = LINK.lock().unwrap();
    Ok(
        json!({"connected":link.connected(),"pairing":link.pairing(),"browser":browser,"version":link.version,"logs":logs,"events":events}),
    )
}

#[test]
fn one_time_pairing_and_log_retention() {
    let dir = tempfile::tempdir().unwrap();
    let app = App {
        path: storage::initialize(dir.path()).unwrap(),
        key: "synthetic-secret".into(),
    };
    let db = Connection::open(&app.path).unwrap();
    let mut link = Link::default();
    prepare(&app, &mut link).unwrap();
    let file = directory(&app).join("pair.json");
    let data = fs::read_to_string(file).unwrap();
    assert!(!data.contains(&app.key));
    let ticket = serde_json::from_str::<V>(&data).unwrap()["ticket"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(!link.redeem("incorrect"));
    assert!(link.redeem(&ticket));
    assert!(!link.redeem(&ticket));
    assert!(!link.connected());
    link.ticket = Some((ticket.clone(), Instant::now() - Duration::from_secs(301)));
    assert!(!link.redeem(&ticket));
    link.heartbeat = Some(Instant::now() - Duration::from_secs(91));
    assert!(!link.connected());
    for _ in 0..105 {
        log(&db, "success", "同步", "成功").unwrap();
    }
    assert_eq!(
        db.query_row("SELECT count(*) FROM extension_log", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        100
    );
}

#[test]
fn loopback_handshake() {
    let dir = tempfile::tempdir().unwrap();
    let app = App {
        path: storage::initialize(dir.path()).unwrap(),
        key: "mock-token".into(),
    };
    prepare(&app, &mut LINK.lock().unwrap()).unwrap();
    let ticket = fs::read_to_string(directory(&app).join("pair.json")).unwrap();
    let data: V = serde_json::from_str(&ticket).unwrap();
    let token = data["ticket"].as_str().unwrap();
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let test = |path: &str, auth: &str, body: V| {
        std::thread::scope(|scope| {
            let response = scope.spawn(|| {
                ureq::post(&format!("http://{}/{path}", server.server_addr()))
                    .set("X-Token", auth)
                    .set("X-Applyst-Version", "0.3.0")
                    .set("X-Applyst-Reload", "1")
                    .timeout(Duration::from_secs(5))
                    .send_json(body)
            });
            let req = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            extension_request(&app, req);
            match response.join().unwrap() {
                Ok(r) => r.into_json::<V>().unwrap(),
                Err(ureq::Error::Status(403, _)) => json!("forbidden"),
                Err(e) => panic!("{e}"),
            }
        })
    };
    assert_eq!(test("pair", "invalid", json!({})), "forbidden");
    assert_eq!(test("pair", token, json!({}))["token"], app.key);
    assert!(!directory(&app).join("pair.json").exists());
    assert_eq!(test("pair", token, json!({})), "forbidden");
    assert!(!LINK.lock().unwrap().connected());
    assert_eq!(test("ping", &app.key, json!({})), true);
    assert_eq!(test("reload_check", "invalid", json!({})), "forbidden");
    assert_eq!(test("reload_check", &app.key, json!({})), true);
    assert_eq!(test("detail_wait", &app.key, json!({})), "reload");
    assert_eq!(
        test("jobs", &app.key, json!([
            {"key":"x","title":"旧标题"},
            {"key":"x","title":"模拟岗位","description":"模拟描述"}
        ])),
        true
    );
    assert_eq!(test("authorize", &app.key, json!({"id":1})), "forbidden");
    assert_eq!(test("plan_enqueue", &app.key, json!({})), "forbidden");
    let snapshot = run(&app, "connector", json!({"action":"refresh"})).unwrap();
    assert_eq!(snapshot["connected"], true);
    assert_eq!(snapshot["version"], "0.3.0");
    assert_eq!(snapshot["logs"][0]["task"], "岗位同步");
    assert_eq!(snapshot["logs"][0]["titles"], json!(["模拟岗位"]));
    assert_eq!(snapshot["logs"][0]["detail"], "同步 1 个岗位");
    for secret in [token, &app.key, "模拟描述", "旧标题"] {
        assert!(!snapshot.to_string().contains(secret));
    }
    let db = Connection::open(&app.path).unwrap();
    log(&db, "success", "岗位同步", "同步 3 个岗位").unwrap();
    let legacy = run(&app, "connector", json!({"action":"refresh"})).unwrap();
    assert_eq!(legacy["logs"][0]["detail"], "同步 3 个岗位");
    assert!(legacy["logs"][0].get("titles").is_none());
}

#[test]
fn event_upgrade_and_aggregation() {
    let dir=tempfile::tempdir().unwrap();
    let old=dir.path().join("before.db");
    let copy=dir.path().join("applyst.db");
    let schema=include_str!("../schema.sql");
    {
        let db=Connection::open(&old).unwrap();
        db.execute_batch(schema.split("CREATE TABLE IF NOT EXISTS connector_events").next().unwrap()).unwrap();
        db.execute_batch("PRAGMA user_version=2").unwrap();
    }
    fs::copy(old,copy).unwrap();
    let db=Connection::open(storage::initialize(dir.path()).unwrap()).unwrap();
    for _ in 0..2 {
        extension_event(&db,&json!({"action":"scan","detail":"secret"})).unwrap();
    }
    assert!(extension_event(&db,&json!({"action":"secret"})).is_err());
    let rows=events(&db).unwrap();
    assert_eq!(rows[0]["count"],2);
    assert!(!rows.to_string().contains("secret"));
    for n in 0..505 {event(&db,"桌面端",&n.to_string(),"test",true,"test").unwrap();}
    assert_eq!(events(&db).unwrap().as_array().unwrap().len(),500);
}

#[test]
fn contact_failures_keep_each_attempt_without_raw_error() {
    let db=Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    for page in [2,3] {
        extension_event(&db,&json!({"action":"contactFailed","code":"pager","page":page,
            "seen":40,"detail":"private","mode":"startup"})).unwrap();
    }
    let rows=db.prepare("SELECT detail FROM extension_log ORDER BY id").unwrap()
        .query_map([],|r|r.get::<_,String>(0)).unwrap().collect::<rusqlite::Result<Vec<_>>>().unwrap();
    assert_eq!(rows.len(),2);
    assert!(rows[0].contains("第 2 页") && rows[1].contains("第 3 页"));
    assert!(rows.iter().all(|r|!r.contains("private")));
    assert_eq!(events(&db).unwrap()[0]["count"],2);
}
