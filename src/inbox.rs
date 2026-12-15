use super::*;

// data_version can only be compared across reads on the same connection.
static MONITOR: Mutex<Option<(PathBuf, Connection)>> = Mutex::new(None);
pub fn version(app: &App) -> ResultV {
    let mut guard = MONITOR.lock().unwrap();
    if guard.as_ref().map(|v| &v.0) != Some(&app.path) {
        *guard = Some((app.path.clone(), Connection::open(&app.path)?));
    }
    let db = &guard.as_ref().unwrap().1;
    let n: i64 = db.query_row("PRAGMA data_version", [], |r| r.get(0))?;
    Ok(json!(n))
}

pub(super) const BASE:&str="WITH base AS NOT MATERIALIZED (
 SELECT i.*, i.status AS state,
 r.display_name,r.role,r.observed_at,r.observed_activity,coalesce(r.activity_label,'未知') activity_label,
 CASE r.activity_label WHEN '在线' THEN 0 WHEN '刚刚活跃' THEN 0
 WHEN '1小时内活跃' THEN 1 WHEN '24小时内活跃' THEN 1 WHEN '今日活跃' THEN 1 WHEN '3日内活跃' THEN 2
 WHEN '7日内活跃' THEN 3 WHEN '超过7天未活跃' THEN 6 ELSE 4 END activity_rank,
 coalesce(nullif(trim(location),''),'待补全') city,
 coalesce(nullif(trim(experience),''),'待补全') exp,
 coalesce(trim(description),'')<>'' has_jd,
 EXISTS(SELECT 1 FROM detail_requests WHERE job_id=i.id AND result='unavailable') unavailable
 FROM inbox i LEFT JOIN recruiter_activity r ON r.job_id=i.id
)";
const FILTER:&str=", scoped AS NOT MATERIALIZED (
 SELECT *,CASE WHEN unavailable THEN '不可访问'
 WHEN NOT has_jd OR city='待补全' OR exp IN ('待补全','学历不限')
 OR coalesce(trim(salary),'') IN ('','待补全') OR salary GLOB '*[\u{e000}-\u{f8ff}]*' THEN '待补采'
 ELSE '已补齐' END detail
 FROM base WHERE CASE WHEN ?1='all' THEN state!='ignored' ELSE state=?1 END
), hits AS NOT MATERIALIZED (
 SELECT scoped.*,c.progress FROM scoped LEFT JOIN chat_summary c ON c.job_id=scoped.id WHERE
 CASE ?7 WHEN '' THEN 1 WHEN '对方已回复' THEN c.replied WHEN '对方主动联系' THEN c.initiator='boss'
 WHEN '超过3天未回复' THEN c.last_side='me' AND c.last_ms>0 AND c.last_ms<(unixepoch()-259200)*1000
 WHEN '已发简历' THEN scoped.resume_seen IS NOT NULL
 WHEN '待我回复' THEN c.last_side='boss' AND c.intent_code IS NOT 'decline'
 WHEN '我已发消息' THEN c.last_side='me'
 ELSE c.progress=?7 END AND (?2='' OR city=?2) AND (?3='' OR exp=?3) AND (?4='' OR detail=?4)
 AND CASE ?6 WHEN '' THEN 1 WHEN '全部' THEN 1 WHEN '默认' THEN ?1!='all' OR activity_rank!=6 ELSE activity_label=?6 END
 AND (?5='' OR instr(lower(concat_ws(' ',title,company,coalesce(location,''),coalesce(experience,''),
 (SELECT group_concat(tag,' ') FROM job_tags WHERE job_id=scoped.id))),lower(?5))>0)
) ";

pub(super) fn records(mut stmt: rusqlite::Statement, args: impl rusqlite::Params) -> ResultV {
    let mut out = vec![];
    for item in stmt.query_map(args, |r| r.get::<_, String>(0))? {
        out.push(serde_json::from_str::<V>(&item?)?);
    }
    Ok(V::Array(out))
}

pub fn query(db: &Connection, op: &str, p: &V) -> ResultV {
    let tx = db.unchecked_transaction()?;
    if op == "explore_jobs" {
        let session = p["session"].as_str().ok_or("缺少会话")?;
        let kind = p["kind"].as_str().ok_or("缺少结果类型")?;
        let keyword = p["keyword"].as_str().unwrap_or("").trim();
        let page = p["page"].as_i64().unwrap_or(1).clamp(1, 100000);
        let scope = format!("{BASE}, hits AS (
            SELECT b.* FROM base b JOIN assistant_jobs a ON a.job=b.id
            WHERE a.session=?1 AND a.kind=?2 AND b.state IN ('new','draft')
            AND (instr(lower(b.title),lower(?3)) OR instr(lower(b.company),lower(?3))
              OR EXISTS(SELECT 1 FROM job_tags t WHERE t.job_id=b.id AND instr(lower(t.tag),lower(?3))))
        )");
        let total: i64 = tx.query_row(&format!("{scope} SELECT count(*) FROM hits"),
            params![session,kind,keyword], |row| row.get(0))?;
        let fields = if p["view"] == "tags" {
            "SELECT json_array(substr(t.tag,1,40),count(*)) FROM hits h JOIN job_tags t ON t.job_id=h.id
             GROUP BY t.tag ORDER BY count(*) DESC,t.tag"
        } else {
            "SELECT json_array(id,substr(title,1,64),substr(company,1,40),location,salary)
             FROM hits ORDER BY id DESC"
        };
        let mut items = records(tx.prepare(&format!("{scope} {fields} LIMIT 11 OFFSET ?4"))?,
            params![session,kind,keyword,(page-1)*10])?;
        let rows = items.as_array_mut().unwrap();
        let more = rows.len()>10;
        rows.truncate(10);
        return Ok(json!({"total":total,"items":items,"more":more}))
    }
    if op == "assistant_rows" {
        let sql=format!("{BASE} SELECT json_object('id',id,'title',title,'company',company,'location',location,
          'activityLabel',activity_label,'recruiterName',display_name,'recruiterRole',role,'experience',experience,'salary',salary,'body',body,'ready',recruiter_key IS NOT NULL,'url',url)
          FROM base WHERE state IN ('new','draft')
          AND (?1 IS NULL OR id IN (SELECT value FROM json_each(?1)))
          AND (NOT EXISTS(SELECT 1 FROM json_each(?2,'$.titles')) OR EXISTS(SELECT 1 FROM json_each(?2,'$.titles') WHERE instr(lower(title),lower(value))))
          AND (NOT EXISTS(SELECT 1 FROM json_each(?2,'$.cities')) OR EXISTS(SELECT 1 FROM json_each(?2,'$.cities') WHERE instr(lower(location),lower(value))))
          AND NOT EXISTS(SELECT 1 FROM json_each(?2,'$.keywords') WHERE NOT instr(lower(concat_ws(' ',title,company,coalesce(experience,''),coalesce(description,''),coalesce(location,''))),lower(value)))
          AND NOT EXISTS(SELECT 1 FROM json_each(?2,'$.exclude') WHERE instr(lower(concat_ws(' ',title,company,coalesce(experience,''),coalesce(description,''),coalesce(location,''))),lower(value)))
          ORDER BY id DESC");
        return records(
            tx.prepare(&sql)?,
            params![
                p["ids"].as_array().map(|a| json!(a).to_string()),
                p["filters"].to_string()
            ],
        );
    }
    let folder = p["folder"].as_str().unwrap_or("all");
    let f = |k: &str| p["filters"][k].as_str().unwrap_or("");
    let args = [
        folder,
        f("location"),
        f("experience"),
        f("detail"),
        p["q"].as_str().unwrap_or(""),
        f("activity"),
        f("progress"),
    ];
    let prefix = format!("{BASE}{FILTER}");
    if op == "inbox_ids" {
        let condition = match p["kind"].as_str() {
            Some("missing") => "detail='待补采'",
            Some("eligible") => "state IN ('new','draft')",
            _ => return Err("无效批次".into()),
        };
        let mut stmt = tx.prepare(&format!(
            "{prefix} SELECT id FROM hits WHERE {condition} ORDER BY id DESC"
        ))?;
        let ids = stmt
            .query_map(args, |r| r.get::<_, i64>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        return Ok(json!(ids));
    }
    let mut counts = json!({});
    let (mut total, mut jd) = (0i64, 0i64);
    let mut stmt = tx.prepare(&format!(
        "{BASE} SELECT state,count(*),sum(has_jd) FROM base GROUP BY state"
    ))?;
    let mut groups = stmt.query([])?;
    while let Some(r) = groups.next()? {
        let state: String = r.get(0)?;
        let n: i64 = r.get(1)?;
        total += n;
        if state != "ignored" {
            jd += r.get::<_, i64>(2)?;
        }
        counts[state] = json!(n);
    }
    counts["all"] = json!(total - counts["ignored"].as_i64().unwrap_or(0));
    let (n,missing,eligible):(i64,i64,i64)=tx.query_row(&format!("{prefix} SELECT count(*),
        count(*) FILTER(WHERE detail='待补采'), count(*) FILTER(WHERE state IN ('new','draft')) FROM hits"),
        args,|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    let size = p["size"].as_i64().unwrap_or(20).clamp(1, 100);
    let page = p["page"]
        .as_i64()
        .unwrap_or(1)
        .clamp(1, ((n + size - 1) / size).max(1));
    let mut options = json!({});
    for field in ["city", "exp"] {
        let mut stmt=tx.prepare(&format!("{BASE} SELECT DISTINCT {field} FROM base WHERE CASE WHEN ?1='all' THEN state!='ignored' ELSE state=?1 END"))?;
        options[field] = json!(stmt
            .query_map([folder], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?);
    }
    let jobs=records(tx.prepare(&format!("{prefix} SELECT json_object('id',id,'title',title,'company',company,'url',url,
      'location',location,'experience',experience,'salary',salary,'activityLabel',activity_label,'recruiterName',display_name,'recruiterRole',role,'status',state,'observedActivity',observed_activity,'observedAt',observed_at,'date',collected_at,'unavailable',unavailable,
      'progress',progress,'logo',(SELECT id FROM company_logos WHERE company=hits.company),
      'authorized',status='queued' AND authorized_until>unixepoch())
      FROM hits ORDER BY CASE WHEN ?8 THEN activity_rank END,
      CASE WHEN ?8 AND activity_rank!=4 THEN observed_at/60 END DESC,CASE WHEN ?8 THEN substr(collected_at,1,16) END DESC,id DESC LIMIT ?9 OFFSET ?10"))?,
      params![args[0],args[1],args[2],args[3],args[4],args[5],args[6],p["activeFirst"]==true,size,(page-1)*size])?;
    Ok(
        json!({"jobs":jobs,"page":page,"size":size,"count":n,"counts":counts,"total":total,"jd":jd,
        "missing":missing,"eligible":eligible,"options":options}),
    )
}

#[test]
fn pages() {
    let dir = tempfile::tempdir().unwrap();
    let app = App {
        path: dir.path().join("test.db"),
        key: String::new(),
    };
    Connection::open(&app.path)
        .unwrap()
        .execute_batch(include_str!("../schema.sql"))
        .unwrap();
    let call = |op, p| run(&app, op, p).unwrap();
    let v = version(&app).unwrap();
    call(
        "jobs",
        json!([{"key":"a","title":"甲","description":"Rust","tags":["SQL"]},{"key":"b","title":"乙","location":"北京"},{"key":"c","title":"丙","contacted":true}]),
    );
    assert_ne!(v, version(&app).unwrap());
    let data = call("inbox_page", json!({"size":2,"page":9}));
    assert_eq!(data["page"], 2);
    assert_eq!(data["jobs"][0]["id"], 1);
    assert!(data["jobs"][0].get("description").is_none());
    assert_eq!(call("job_detail", json!({"id":1}))["description"], "Rust");
    assert_eq!(data["counts"]["contacted"], 1);
    assert_eq!(call("inbox_ids", json!({"kind":"eligible"})), json!([2, 1]));
    assert_eq!(call("inbox_page", json!({"q":"sql"}))["count"], 1);
    assert_eq!(
        call(
            "inbox_page",
            json!({"filters":{"location":"北京","detail":"待补采"}})
        )["missing"],
        1
    );
    assert_eq!(
        call("assistant_rows", json!({"filters":{"keywords":["rust"]}}))[0]["id"],
        1
    );
    call("ignore", json!({"id":1}));
    assert_eq!(call("inbox_page", json!({"q":"sql"}))["count"], 0);
    assert_eq!(call("inbox_page", json!({"folder":"ignored"}))["count"], 1);
}

#[test]
fn explore_saved_results() {
    let dir = tempfile::tempdir().unwrap();
    let app = App { path: dir.path().join("test.db"), key: String::new() };
    Connection::open(&app.path).unwrap().execute_batch(include_str!("../schema.sql")).unwrap();
    let call = |op,p| run(&app,op,p).unwrap();
    let ids: Vec<_> = (1..=322).collect();
    let jobs: Vec<_> = ids.iter().map(|i| json!({
        "key":i.to_string(),"title":format!("岗位{i}"),"tags":["教育"],"description":"不应回传"
    })).collect();
    call("jobs",json!(jobs));
    call("session_save",json!({"session":"a","history":{"messages":[]}}));
    call("session_set_jobs",json!({"session":"a","kind":"results","ids":ids,"mode":"ignore"}));
    let mut args = json!({"session":"a","kind":"results","view":"rows","page":1});
    let page = call("explore_jobs",args.clone());
    assert_eq!(page["total"],322);
    assert_eq!(page["items"].as_array().unwrap().len(),10);
    assert_eq!(page["more"],true);
    assert!(!page.to_string().contains("不应回传"));
    args["page"]=json!(33);
    assert_eq!(call("explore_jobs",args.clone())["items"].as_array().unwrap().len(),2);
    args["page"]=json!(1);
    args["view"]=json!("tags");
    args["keyword"]=json!("教育");
    assert_eq!(call("explore_jobs",args.clone())["items"],json!([["教育",322]]));
    args["session"]=json!("other");
    assert_eq!(call("explore_jobs",args)["total"],0);
}
