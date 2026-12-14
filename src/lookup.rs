use super::*;
use std::sync::mpsc;
use std::time::Instant;

struct Task {
    payload: V,
    claimed: bool,
    reply: mpsc::Sender<V>,
}
static TASK: Mutex<Option<Task>> = Mutex::new(None);

pub fn request(app: &App, p: &V) -> ResultV {
    let query = p["query"].as_str().ok_or("缺少关键词参数")?.trim();
    let city = p["city"].as_str().unwrap_or("").trim();
    if query.chars().count() > 80 || city.chars().count() > 24 {
        return Err("搜索词或城市过长".into());
    }
    let (reply, rx) = mpsc::channel();
    {
        let mut task = TASK.lock().unwrap();
        if task.is_some() {
            return Err("已有岗位发现任务执行中".into());
        }
        *task = Some(Task {
            payload: json!({"ticket":uuid::Uuid::new_v4().to_string(),"query":query,"city":city}),
            claimed: false,
            reply,
        });
    }
    *DETAIL_WAKE.0.lock().unwrap() = true;
    DETAIL_WAKE.1.notify_one();
    let result = rx.recv_timeout(Duration::from_secs(45));
    TASK.lock().unwrap().take();
    let result = result.map_err(|_| "发现超时，请检查 Chrome、扩展版本、配对及采集冷却状态")?;
    match result["error"].as_str() {
        Some("login") => Err("请在 BOSS 专窗登录后重试".into()),
        Some("verify") => Err("请在 BOSS 专窗完成验证".into()),
        Some(_) => Err("未能读取岗位列表，请检查专窗、访问限制和页面状态".into()),
        None => {
            let jobs = result["jobs"].as_array().ok_or("缺少列表回执")?;
            let ids = run(app, "lookup_jobs", json!(jobs))?;
            if !jobs.is_empty() && ids == json!([]) {
                return Err("未识别到有效岗位".into());
            }
            Ok(ids)
        }
    }
}

pub fn claim(state: &mut Discovery) -> Option<V> {
    let mut guard = TASK.lock().unwrap();
    let task = guard.as_mut()?;
    if task.claimed {
        return None;
    }
    if state
        .last
        .is_some_and(|t| t.elapsed() < Duration::from_secs(15))
    {
        return Some(json!({"waiting":true}));
    }
    state.last = Some(Instant::now());
    task.claimed = true;
    Some(task.payload.clone())
}

pub fn finish(p: V) -> ResultV {
    let mut guard = TASK.lock().unwrap();
    let task = guard
        .as_mut()
        .filter(|t| t.claimed && t.payload["ticket"] == p["ticket"])
        .ok_or("任务已过期")?;
    task.reply.send(p)?;
    Ok(json!(true))
}

#[test]
fn round_trip() {
    let app = App {
        path: std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()),
        key: String::new(),
    };
    Connection::open(&app.path)
        .unwrap()
        .execute_batch(include_str!("../schema.sql"))
        .unwrap();
    run(&app, "jobs", json!([{"key":"old","title":"历史"}])).unwrap();
    std::thread::scope(|scope| {
        let handle = scope.spawn(|| request(&app, &json!({"query":"Rust"})).unwrap());
        let mut state = Discovery::default();
        let start = Instant::now();
        let task = loop {
            if let Some(t) = claim(&mut state) {
                break t;
            }
            assert!(start.elapsed() < Duration::from_secs(3));
            std::thread::sleep(Duration::from_millis(5));
        };
        assert_eq!(task["query"], "Rust");
        assert!(claim(&mut state).is_none());
        assert!(finish(json!({"ticket":"wrong"})).is_err());
        let job = json!({"key":"new","title":"Rust"});
        finish(json!({"ticket":task["ticket"],"jobs":[job,job]})).unwrap();
        assert_eq!(handle.join().unwrap(), json!([2]));
    });
    fs::remove_file(app.path).unwrap();
}
