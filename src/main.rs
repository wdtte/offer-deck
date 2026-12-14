mod settings;
use rusqlite::{params, Connection};
use serde_json::{json, Value as V};
use std::{
    fs,
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
    time::Duration,
};
use tauri::Manager;
type ResultV = Result<V, Box<dyn std::error::Error>>;
struct App {
    path: PathBuf,
    key: String,
}
fn run(app: &App, op: &str, p: V) -> ResultV {
    let db = Connection::open(&app.path)?;
    db.busy_timeout(Duration::from_secs(5))?;
    db.execute_batch("PRAGMA foreign_keys=ON")?;
    let id = p["id"].as_i64().unwrap_or_default();
    let s = |k: &str| p[k].as_str().unwrap_or("").trim();
    let exec = |sql: &str| db.execute(sql, [id]);
    let n=match op{
 "settings"=>return settings::read(&db),
 "configure"=>return settings::save(&db,&p),
 "pdf"=>return settings::pdf(s("data")),
 "ai"|"analysis"=>return settings::generate(&db,p,op=="analysis"),
 "info"=>return Ok(json!({"key":app.key,"path":app.path})),
 "list"=>{
 let mut q=db.prepare("SELECT json_object('id',id,'title',title,'company',company,'salary',salary,'location',location,'experience',experience,'description',description,'url',url,'date',collected_at,'body',body,'status',case when contacted=1 and status in ('new','draft') then 'contacted' else status end,'contacted',contacted,'analysis',analysis,'task',task,'attachment',(select filename from dispatch where dispatch.task=inbox.task),'authorized',(select authorized_until>unixepoch() from dispatch where dispatch.task=inbox.task),'confirmed',confirmed_body,'result',result_detail,'ready',recruiter_key IS NOT NULL) FROM inbox LEFT JOIN job_extra e ON e.job_id=inbox.id ORDER BY id DESC")?;
 let mut rows=vec![];
 for row in q.query_map([],|r|r.get::<_,String>(0))?{rows.push(serde_json::from_str::<V>(&row?)?)}
 return Ok(V::Array(rows))
 },
 "jobs"=>{
 let tx=db.unchecked_transaction()?;
 for j in p.as_array().ok_or("invalid jobs")?{
 let f=|k:&str|j[k].as_str().unwrap_or("").trim();
 let key=f("key");
 if key.is_empty()||!key.bytes().all(|c|c.is_ascii_alphanumeric()||b"_-".contains(&c))||f("title").is_empty(){continue}
 db.execute("INSERT INTO jobs(job_key,url,title,company,salary,location,experience,description,recruiter_key) VALUES(?,?,?,?,?,?,?,?,nullif(?,'')) ON CONFLICT(platform,job_key) DO UPDATE SET last_seen_at=CURRENT_TIMESTAMP,title=excluded.title,company=coalesce(nullif(excluded.company,''),company),salary=coalesce(nullif(excluded.salary,''),salary),location=coalesce(nullif(excluded.location,''),location),experience=coalesce(nullif(excluded.experience,''),experience),description=coalesce(nullif(excluded.description,''),description),recruiter_key=coalesce(excluded.recruiter_key,recruiter_key)",params![key,format!("https://www.zhipin.com/job_detail/{key}.html"),f("title"),f("company"),f("salary"),f("location"),f("experience"),f("description"),f("boss")])?;
 if let Some(contact)=j["contacted"].as_bool(){
 db.execute("INSERT INTO job_extra(job_id,contacted) SELECT id,? FROM jobs WHERE job_key=? ON CONFLICT(job_id) DO UPDATE SET contacted=max(coalesce(contacted,0),excluded.contacted)",params![contact,key])?;
 if contact { db.execute("UPDATE deliveries SET state='cancelled' WHERE job_id=(SELECT id FROM jobs WHERE job_key=?) AND state='queued'",[key])?; }
 }
 }
 tx.commit()?;1
 },
 "save"=>db.execute("INSERT INTO drafts(account_key,job_id,body) VALUES('local',?,?) ON CONFLICT DO UPDATE SET body=excluded.body,updated_at=CURRENT_TIMESTAMP",params![id,s("body")])?,

 "detail"=>{
 let tx=db.unchecked_transaction()?;
 db.execute("INSERT OR IGNORE INTO job_extra(job_id) SELECT id FROM jobs",[])?;
 let row=db.query_row("UPDATE job_extra SET checked=unixepoch() WHERE job_id=(SELECT id FROM jobs JOIN job_extra ON job_id=id WHERE (coalesce(description,'')='' OR recruiter_key IS NULL OR contacted IS NULL) AND checked<unixepoch()-86400 ORDER BY (coalesce(description,'')='') DESC,id DESC LIMIT 1) RETURNING job_id",[],|r|r.get::<_,i64>(0));
 let result=match row{Ok(k)=>db.query_row("SELECT url FROM jobs WHERE id=?",[k],|r|r.get::<_,String>(0))?.into(),Err(rusqlite::Error::QueryReturnedNoRows)=>V::Null,Err(e)=>return Err(e.into())};
 tx.commit()?;return Ok(result)
 },
 "confirm"=>{
 let tx=db.unchecked_transaction()?;
 let attach=p["attach"]==true;
 let n=db.execute("INSERT INTO deliveries(account_key,job_id,recruiter_key,confirmed_body) SELECT 'local',id,recruiter_key,body FROM inbox WHERE id=? AND status='draft' AND body=? AND recruiter_key IS NOT NULL AND NOT EXISTS(SELECT 1 FROM job_extra WHERE job_id=? AND contacted=1)",params![id,s("body"),id])?;
 if n==0{return Err("无法加入待投递，请核对沟通状态和草稿".into())}
 db.execute("INSERT INTO dispatch(task,title,company,image,filename) SELECT ?,title,company,iif(?,image,''),iif(?,filename,'') FROM jobs,preferences WHERE jobs.id=? AND (?=0 OR image!='')",params![db.last_insert_rowid(),attach,attach,id,attach]).and_then(|n|if n==1{Ok(n)}else{Err(rusqlite::Error::QueryReturnedNoRows)})?;
 tx.commit()?;1
 },
 "preview"=>return Ok(json!(db.query_row("SELECT image FROM dispatch WHERE task=?",[id],|r|r.get::<_,String>(0))?)),
 "authorize"=>db.execute("UPDATE dispatch SET authorized_until=unixepoch()+90 WHERE task=? AND task IN (SELECT t.id FROM deliveries t JOIN jobs j ON t.job_id=j.id WHERE t.state='queued' AND t.recruiter_key=j.recruiter_key AND j.title=dispatch.title AND j.company=dispatch.company AND NOT EXISTS(SELECT 1 FROM job_extra WHERE job_id=j.id AND contacted=1)) AND NOT EXISTS(SELECT 1 FROM deliveries WHERE state IN ('sending','review'))", [id])?,
 "ignore"=>exec("INSERT INTO ignored SELECT id FROM inbox WHERE id=? AND status IN ('new','draft')")?,
 "restore"=>exec("DELETE FROM ignored WHERE job_id=?")?,
 "cancel"=>exec("UPDATE deliveries SET state='cancelled' WHERE job_id=? AND state IN ('queued','review')")?,
 "sent"=>exec("UPDATE deliveries SET state='sent',finished_at=CURRENT_TIMESTAMP WHERE job_id=? AND state='review'")?,
 "copy"=>{
 let text=s("text");
 if text.is_empty(){return Err("没有可复制的内容".into())}
 let mut child=Command::new("pbcopy").stdin(Stdio::piped()).spawn()?;
 child.stdin.as_mut().ok_or("无法连接系统剪贴板")?.write_all(text.as_bytes())?;
 if !child.wait()?.success(){return Err("复制到系统剪贴板失败".into())}
 1
 },
 "open"=>{
 let url=s("url");
 if !url.starts_with("https://www.zhipin.com/job_detail/"){return Err("只允许打开 BOSS 直聘岗位页面".into())}
 Command::new("open").arg(url).spawn()?;1
 },
 "claim"=>{
 let tx=db.unchecked_transaction()?;
 let task=db.query_row("UPDATE deliveries SET state='sending',claimed_at=CURRENT_TIMESTAMP WHERE id=(SELECT min(t.id) FROM deliveries t JOIN dispatch d ON t.id=d.task JOIN jobs j ON j.id=t.job_id WHERE t.state='queued' AND t.account_key='local' AND d.authorized_until>unixepoch() AND j.title=d.title AND j.company=d.company AND j.recruiter_key=t.recruiter_key AND NOT EXISTS(SELECT 1 FROM job_extra WHERE job_id=j.id AND contacted=1)) AND NOT EXISTS(SELECT 1 FROM deliveries WHERE state IN ('sending','review')) RETURNING id",[],|r|r.get::<_,i64>(0));
 let task=match task{Ok(t)=>t,Err(rusqlite::Error::QueryReturnedNoRows)=>return Ok(V::Null),Err(e)=>return Err(e.into())};
 let data=db.query_row("SELECT json_object('id',t.id,'url',j.url,'boss',t.recruiter_key,'body',t.confirmed_body,'title',j.title,'image',d.image) FROM deliveries t JOIN dispatch d ON d.task=t.id JOIN jobs j ON j.id=t.job_id WHERE t.id=?",[task],|r|r.get::<_,String>(0))?;
 tx.commit()?;return Ok(serde_json::from_str(&data)?)
 },
 "result"=>{
 let tx=db.unchecked_transaction()?;
 let changed=db.execute("UPDATE deliveries SET state=?,result_detail=?,finished_at=CURRENT_TIMESTAMP WHERE id=? AND state='sending' AND ? IN ('review','sent','skipped')",params![s("state"),s("detail"),id,s("state")])?;
 if changed==1 && matches!(s("state"),"sent"|"skipped"){
 db.execute("INSERT INTO job_extra(job_id,contacted) SELECT job_id,1 FROM deliveries WHERE id=? ON CONFLICT(job_id) DO UPDATE SET contacted=1",[id])?;
 }
 tx.commit()?;
 changed
 },
 _=>return Err("unknown operation".into())
 };
    if n == 0 {
        return Err("状态已变化或岗位资料不完整，请刷新".into());
    }
    Ok(json!(true))
}
#[tauri::command]
async fn call(app: tauri::State<'_, App>, op: String, p: V) -> Result<V, String> {
    let a = App {
        path: app.path.clone(),
        key: app.key.clone(),
    };
    tauri::async_runtime::spawn_blocking(move || run(&a, &op, p).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}
fn main() {
    tauri::Builder::default().setup(|a|{
 let dir=a.path().app_data_dir()?;fs::create_dir_all(&dir)?;
 use std::os::unix::fs::PermissionsExt;
 fs::set_permissions(&dir,fs::Permissions::from_mode(0o700))?;
 let file=dir.join("token");
 if !file.exists(){use std::os::unix::fs::OpenOptionsExt;fs::OpenOptions::new().create_new(true).write(true).mode(0o600).open(&file)?.write_all(uuid::Uuid::new_v4().to_string().as_bytes())?}
 let app=App{path:dir.join("data.db"),key:fs::read_to_string(file)?};
 let server=tiny_http::Server::http("127.0.0.1:17639").map_err(|e|e.to_string())?;
 let db=Connection::open(&app.path)?;
 db.execute_batch(include_str!("../schema.sql"))?;
 let _=db.execute("ALTER TABLE jobs ADD COLUMN experience TEXT",[]);
 db.execute("INSERT OR IGNORE INTO dispatch(task,title,company,image,filename) SELECT t.id,j.title,j.company,'','' FROM deliveries t JOIN jobs j ON t.job_id=j.id WHERE t.state='queued'",[])?;
 db.execute("UPDATE dispatch SET authorized_until=0",[])?;
 db.execute("UPDATE deliveries SET state='review',result_detail='应用重启，请核实发送结果' WHERE state='sending'",[])?;
 a.manage(App{path:app.path.clone(),key:app.key.clone()});
 std::thread::spawn(move||for mut req in server.incoming_requests(){
 let mut body=String::new();
 let ok=req.headers().iter().any(|h|h.field.equiv("X-Token")&&h.value.as_str()==app.key);
 let op=req.url().trim_start_matches('/').to_string();
 let (code,out)=if ok&&matches!(op.as_str(),"jobs"|"detail"|"claim_v2"|"result"|"ping")&&req.body_length().unwrap_or(0)<4000000&&req.as_reader().read_to_string(&mut body).is_ok(){
 if op=="ping"{(200,json!(true))}else{match run(&app,if op=="claim_v2"{"claim"}else{&op},serde_json::from_str(&body).unwrap_or_default()){Ok(v)=>(200,v),Err(e)=>(400,json!(e.to_string()))}}
 }else{(403,V::Null)};
 let _=req.respond(tiny_http::Response::from_string(out.to_string()).with_status_code(code));
 });
 Ok(())
 }).invoke_handler(tauri::generate_handler![call]).run(tauri::generate_context!()).expect("Offer Deck");
}

#[test]
fn workflow() {
    let app = App {
        path: std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()),
        key: String::new(),
    };
    Connection::open(&app.path)
        .unwrap()
        .execute_batch(include_str!("../schema.sql"))
        .unwrap();
    let call = |op, p| run(&app, op, p).unwrap();
    let job = json!([{"key":"j","title":"工程师","experience":"3-5年","boss":"hr"}]);
    call("jobs", job.clone());
    call("jobs", job);
    assert_eq!(call("list", V::Null).as_array().unwrap().len(), 1);
    assert_eq!(call("list", V::Null)[0]["experience"], "3-5年");
    let p = json!({"id":1,"body":"hello"});
    call("save", p.clone());
    assert_eq!(call("claim", V::Null), V::Null);
    call("confirm", p.clone());
    assert!(run(&app, "confirm", p.clone()).is_err());
    call("save", json!({"id":1,"body":"changed"}));
    assert_eq!(call("claim", V::Null), V::Null);
    call("authorize", json!({"id":1}));
    assert_eq!(call("claim", V::Null)["body"], "hello");
    assert_eq!(call("claim", V::Null), V::Null);
    call("result", json!({"id":1,"state":"review"}));
    call("sent", p);
    assert_eq!(call("list", V::Null)[0]["status"], "sent");
    call("jobs", json!([{"key":"next","title":"开发","boss":"abc"}]));
    assert_eq!(
        call("detail", V::Null),
        "https://www.zhipin.com/job_detail/next.html"
    );
    let q = json!({"id":2,"body":"你好","attach":true});
    call("save", q.clone());
    assert!(run(&app, "confirm", q.clone()).is_err());
    let db = Connection::open(&app.path).unwrap();
    db.execute("UPDATE preferences SET image='first',filename='A.pdf'", [])
        .unwrap();
    call("confirm", q.clone());
    db.execute("UPDATE preferences SET image='second'", [])
        .unwrap();
    assert_eq!(call("preview", q.clone()), "first");
    call("authorize", q.clone());
    call(
        "jobs",
        json!([{"key":"next","title":"开发","contacted":true}]),
    );
    assert_eq!(call("claim", V::Null), V::Null);
    assert_eq!(call("list", V::Null)[0]["status"], "contacted");
    assert!(run(&app, "confirm", q).is_err());
    fs::remove_file(app.path).unwrap();
}
