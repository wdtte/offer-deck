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
    let browser = browser();
    let link = LINK.lock().unwrap();
    Ok(
        json!({"connected":link.connected(),"pairing":link.pairing(),"browser":browser,"version":link.version,"logs":logs}),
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
