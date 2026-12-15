use super::*;

fn classify(raw: &str) -> Option<&'static str> {
    let compact = raw.split_whitespace().collect::<String>();
    let s = compact.as_str();
    Some(match s {
        "在线" | "当前在线" => "在线",
        "刚刚活跃" | "刚刚在线" => "刚刚活跃",
        "今日活跃" | "今天活跃" | "今日在线" => "今日活跃",
        "昨日活跃" | "昨天活跃" | "近3天活跃" | "3天内活跃" | "3日内活跃" => {
            "3日内活跃"
        }
        "本周活跃" | "近7天活跃" | "7天内活跃" | "7日内活跃" => "7日内活跃",
        "超过7天未活跃" | "超过7日未活跃" | "30天未活跃" | "一个月未活跃" => {
            "超过7天未活跃"
        }
        _ => {
            let s = s
                .strip_suffix("活跃")
                .or_else(|| s.strip_suffix("在线"))
                .unwrap_or(s);
            if let Some(v) = s.strip_suffix("分钟前") {
                return match v.parse::<u32>().ok()? {
                    0..=14 => Some("刚刚活跃"),
                    15..=59 => Some("1小时内活跃"),
                    _ => None,
                };
            }
            if let Some(v) = s.strip_suffix("小时前") {
                return match v.parse::<u32>().ok()? {
                    0..=23 => Some("24小时内活跃"),
                    _ => None,
                };
            }
            let days = s.strip_suffix("天前")?.parse::<u32>().ok()?;
            match days {
                0 => "今日活跃",
                1..=3 => "3日内活跃",
                4..=7 => "7日内活跃",
                _ => "超过7天未活跃",
            }
        }
    })
}

pub(super) fn save(db: &Connection, id: i64, j: &V) -> rusqlite::Result<()> {
    let field = |key: &str| {
        j[key].as_str().map(str::trim).filter(|s| {
            !s.is_empty() && s.chars().count() <= 64 && !s.chars().any(char::is_control)
        })
    };
    let name = field("recruiterName").filter(|n| Some(*n)!=field("company"));
    let role = field("recruiterRole");
    let activity = field("recruiterActivity").and_then(classify);
    if name.is_none() && role.is_none() && activity.is_none() {
        return Ok(());
    }
    if let Some(n) = name {
        db.execute(
            "DELETE FROM recruiter_profiles WHERE job_id=? AND display_name<>?",
            params![id, n],
        )?;
    }
    db.execute(
        "INSERT INTO recruiter_profiles(job_id,display_name,role,activity,observed_at)
        VALUES(?1,?2,?3,?4,CASE WHEN ?4 IS NOT NULL THEN unixepoch() END)
        ON CONFLICT(job_id) DO UPDATE SET display_name=coalesce(excluded.display_name,display_name),
        role=coalesce(excluded.role,role),activity=coalesce(excluded.activity,activity),
        observed_at=coalesce(excluded.observed_at,observed_at)",
        params![id, name, role, activity],
    )?;
    Ok(())
}

#[test]
fn profiles() {
    let dir = tempfile::tempdir().unwrap();
    let app = App {
        path: storage::initialize(dir.path()).unwrap(),
        key: "mock".into(),
    };
    let call = |op, p| run(&app, op, p).unwrap();
    call(
        "jobs",
        json!([
            {"key":"aa","boss":"a","title":"A","recruiterName":"李女士","recruiterRole":"经理","recruiterActivity":"在线"},
            {"key":"bb","title":"B","recruiterActivity":"9天前活跃"},
            {"key":"cc","title":"C","recruiterActivity":"本月活跃"}
        ]),
    );
    let p = call(
        "inbox_page",
        json!({"filters":{"activity":"默认"},"activeFirst":true}),
    );
    assert_eq!(p["count"], 2);
    assert_eq!(p["jobs"][0]["recruiterName"], "李女士");
    let id = p["jobs"][0]["id"].as_i64().unwrap();
    let detail = || call("job_detail", json!({"id":id}));
    assert_eq!(detail()["recruiterRole"], "经理");
    let db = Connection::open(&app.path).unwrap();
    db.execute(
        "UPDATE recruiter_profiles SET observed_at=unixepoch()-1000 WHERE job_id=?",
        [id],
    )
    .unwrap();
    call("jobs", json!([{"key":"aa","title":"A"}]));
    assert_eq!(detail()["activityLabel"], "未知");
    assert_eq!(detail()["observedActivity"], "在线");
    let unknown = call("inbox_page", json!({"filters":{"activity":"未知"},"activeFirst":true}));
    assert_eq!(unknown["count"], 2);
    let prior = unknown["jobs"].as_array().unwrap().iter().find(|j| j["id"]==id).unwrap();
    assert_eq!(prior["observedActivity"], "在线");
    assert_eq!(prior["observedAt"], detail()["observedAt"]);
    assert_eq!(call("inbox_page", json!({"filters":{"activity":"在线"}}))["count"], 0);
    call("jobs", json!([{"key":"aa","title":"A","boss":"other"}]));
    assert!(detail()["recruiterName"].is_null());
    assert_eq!(detail()["activityLabel"], "未知");
}
