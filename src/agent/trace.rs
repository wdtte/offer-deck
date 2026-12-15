use super::*;

pub(crate) fn upgrade(tx: &rusqlite::Transaction<'_>) -> Result<()> {
    // Legacy turns only stored tool summaries. Do not invent timestamps or replay calls.
    tx.execute_batch("UPDATE agent_trace SET status='interrupted',error='应用退出时未记录完成状态' WHERE status='running';
    INSERT INTO agent_trace(session,run_id,turn,kind,name,input,output,error,status)
    SELECT s.id,'legacy:'||s.id||':'||t.key,CAST(t.key AS INTEGER),'tool',
        json_extract(c.value,'$.name'), c.value->'$.input', c.value->'$.output',json_extract(c.value,'$.error'),
        CASE WHEN json_extract(c.value,'$.error') IS NOT NULL THEN 'error'
             WHEN json_extract(c.value,'$.output.状态')='已取消' THEN 'cancelled'
             WHEN json_extract(c.value,'$.output.失败数')>0 THEN 'partial'
             WHEN json_type(c.value,'$.output') IS NOT NULL THEN 'ok' ELSE 'interrupted' END
    FROM assistant_sessions s,json_each(s.history,'$.traces') t,json_each(t.value) c
    WHERE t.type='array' AND c.type='object' AND json_type(c.value,'$.name')='text'
      AND NOT EXISTS(SELECT 1 FROM agent_trace a WHERE a.session=s.id AND a.turn=CAST(t.key AS INTEGER) AND a.kind='tool')
    ORDER BY s.id,CAST(t.key AS INTEGER),c.key;")?;
    Ok(())
}

pub(crate) fn start(db: &Connection, p: &V) -> Result<i64> {
    let session = field(p, "session");
    let run = field(p, "run_id");
    let turn = p["turn"].as_u64().ok_or("缺少会话轮次")?;
    if session.is_empty() || run.is_empty() {
        return Err("缺少执行编号".into());
    }
    db.execute("INSERT INTO agent_trace(session,run_id,turn,step,kind,name,call_id,input,cached,status,started_at)
        VALUES(?,?,?,?,?,?,?,?,?,'running',CAST(unixepoch('subsec')*1000 AS INTEGER))",
        params![session,run,turn,p["step"].as_i64(),field(p,"kind"),field(p,"name"),p["call_id"].as_str(),p.get("input").map(V::to_string),p["cached"]==true])?;
    Ok(db.last_insert_rowid())
}
pub(crate) fn finish(db: &Connection, p: &V) -> ResultV {
    let n = db.execute(
        "UPDATE agent_trace SET status=?1,output=?2,error=?3,
        finished_at=CAST(unixepoch('subsec')*1000 AS INTEGER),
        duration_ms=max(0,CAST(unixepoch('subsec')*1000 AS INTEGER)-started_at)
        WHERE id=?4 AND session=?5 AND run_id=?6 AND status='running' AND ?1!='running'",
        params![
            field(p, "status"),
            p.get("output").map(V::to_string),
            p["error"].as_str(),
            p["id"].as_i64(),
            field(p, "session"),
            field(p, "run_id")
        ],
    )?;
    if n != 1 {
        return Err("执行记录已结束或不属于当前会话".into());
    }
    Ok(V::Null)
}

fn recovery(db: &Connection, session: &str, turn: usize) -> ResultV {
    let latest = db.query_row(
        "SELECT r.run_id, CASE
         WHEN r.status!='error' THEN r.status
         WHEN r.error LIKE '%本轮达到执行上限%' THEN 'limit'
         WHEN EXISTS(SELECT 1 FROM agent_trace m WHERE m.session=r.session AND m.run_id=r.run_id
           AND m.kind='model' AND m.status='error'
           AND (m.error LIKE '%timed out%' OR m.error LIKE '%timeout%')) THEN 'timeout'
         WHEN EXISTS(SELECT 1 FROM agent_trace m WHERE m.session=r.session AND m.run_id=r.run_id
           AND m.kind='model' AND m.status='error' AND m.error LIKE '%status code 400%') THEN 'rejected'
         ELSE 'error' END
         FROM agent_trace r WHERE r.session=? AND r.turn=? AND r.kind='run' ORDER BY r.id DESC LIMIT 1",
        params![session, turn],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    ).optional()?;
    let Some((run, reason)) = latest else {
        return Ok(V::Null);
    };
    if !matches!(reason.as_str(), "error" | "timeout" | "rejected" | "limit" | "cancelled" | "interrupted") {
        return Ok(V::Null);
    }
    let mut state = json!({"turn":turn, "runId":run, "reason":reason});
    // A commit may have succeeded even if the webview never received its receipt.
    // Only a matching database operation establishes that a confirmation was applied.
    let mut q = db.prepare(
        "SELECT o.action, o.request, coalesce(t.input->'$.target.job_ids',
          (SELECT json_group_array(json_extract(value,'$.id')) FROM json_each(o.after_json)))
         FROM agent_trace c JOIN operation_log o
           ON o.session=c.session AND o.request=json_extract(c.input,'$.request') AND o.action=c.name
         JOIN agent_trace t ON t.session=c.session AND t.run_id=c.run_id AND t.turn=c.turn
           AND t.call_id=c.call_id AND t.kind='tool' AND t.name=c.name
         WHERE c.session=? AND c.turn=? AND c.kind='confirmation' AND c.status='ok' AND o.undone=0
           AND (o.action='create_apply_plan' OR (o.action='mark_jobs' AND t.input->>'$.status'='candidate'))
         ORDER BY o.id",
    )?;
    let mut rows = q.query(params![session, turn])?;
    while let Some(row) = rows.next()? {
        if row.get::<_, String>(0)? == "create_apply_plan" {
            state["planId"] = json!(row.get::<_, String>(1)?);
        } else {
            state["candidateIds"] = serde_json::from_str(&row.get::<_, String>(2)?)?;
        }
    }
    Ok(state)
}

pub(crate) fn diagnostic(message: &str, key: &str) -> String {
    let clean = if key.is_empty() {
        message.to_owned()
    } else {
        message.replace(key, "[已隐藏]")
    };
    clean.lines().take(8).map(|line| {
        let lower = line.to_ascii_lowercase();
        if ["authorization", "bearer ", "api_key", "api-key", "sk-", "://", "cookie:", "/users/", "access_token"]
            .iter().any(|marker| lower.contains(marker)) {
            "[已隐藏可能包含敏感信息的内容]".to_owned()
        } else {
            line.chars().take(800).collect::<String>()
        }
    }).collect::<Vec<_>>().join("\n")
}

fn model_failure(item: &mut V) {
    let message = item["error"].as_str().unwrap_or_default();
    // Older ureq errors prefix the status with the full request URL.
    let (status, detail) = match message.split_once("status code ") {
        Some((_, value)) => {
            let (code, rest) = value.split_once('\n').unwrap_or((value, ""));
            (code.trim().parse::<u16>().ok(), rest)
        }
        None => (None, message),
    };
    let detail = if detail.trim().is_empty() {
        match status {
            Some(400) => "请求参数或消息格式可能不兼容，未记录服务端错误详情。",
            Some(401 | 403) => "请检查 API 密钥和模型访问权限。",
            Some(429) => "请检查模型服务的调用频率和可用额度。",
            _ => "未记录服务端错误详情。",
        }.to_owned()
    } else {
        diagnostic(detail, "")
    };
    item["httpStatus"] = json!(status);
    item["error"] = json!(detail);
}

pub(crate) fn read(db: &Connection, session: &str) -> ResultV {
    let raw: String = db.query_row(
        "SELECT history FROM assistant_sessions WHERE id=?",
        [session],
        |r| r.get(0),
    )?;
    let mut history: V = serde_json::from_str(&raw)?;
    let mut q=db.prepare("SELECT turn,CASE WHEN kind='model' THEN
       json_object('kind','model','name',name,'step',step,'status',status,'error',error,'durationMs',duration_ms)
       ELSE json_object('name',name,'input',json(input),'output',json(output),'error',error,
       'callId',call_id,'status',status,'durationMs',duration_ms,'cached',cached) END
       FROM agent_trace WHERE session=? AND (kind='tool' OR (kind='model' AND status='error')) ORDER BY id")?;
    let mut rows = q.query([session])?;
    let mut groups = json!({});
    while let Some(row) = rows.next()? {
        let turn = row.get::<_, i64>(0)?.to_string();
        let mut item: V = serde_json::from_str(&row.get::<_, String>(1)?)?;
        if item["kind"] == "model" {
            model_failure(&mut item);
        }
        if groups[&turn].is_null() {
            groups[&turn] = json!([])
        }
        groups[&turn].as_array_mut().unwrap().push(item);
    }
    if let Some(map) = groups.as_object().filter(|m| !m.is_empty()) {
        for (k, v) in map {
            history["traces"][k] = v.clone();
        }
    }
    if let Some(map) = history.as_object_mut() {
        map.remove("recovery");
    }
    if let Some(turn) = history["messages"].as_array()
        .and_then(|messages| messages.iter().rposition(|m| m["role"] == "user")) {
        let state = recovery(db, session, turn)?;
        if !state.is_null() {
            history["recovery"] = state;
        }
    }
    Ok(history)
}

pub(crate) fn error_detail(body: &V) -> String {
    let error = body.get("error").unwrap_or(body);
    if let Some(text) = error.as_str() {
        return text.to_owned();
    }
    ["message", "type", "code", "param"].iter().filter_map(|field| {
        let value = &error[*field];
        match value {
            V::String(s) if !s.is_empty() => Some(format!("{field} = {s}")),
            V::Number(n) => Some(format!("{field} = {n}")),
            _ => None,
        }
    }).collect::<Vec<_>>().join("\n")
}

// Keep visible content and tool calls, never HTTP headers or private reasoning fields.
pub(crate) fn collect(output: &mut V, line: &str) {
    let Some(data) = line.strip_prefix("data:") else {
        return;
    };
    let Ok(chunk) = serde_json::from_str::<V>(data) else {
        return;
    };
    for key in ["usage", "model", "id"] {
        if !chunk[key].is_null() {
            output[key] = chunk[key].clone()
        }
    }
    if !chunk["error"].is_null() {
        output["error"] = json!(error_detail(&chunk));
    }
    let choice = &chunk["choices"][0];
    if !choice["finish_reason"].is_null() {
        output["finish_reason"] = choice["finish_reason"].clone()
    }
    let delta = &choice["delta"];
    if let Some(text) = delta["content"].as_str() {
        if let V::String(s) = &mut output["content"] {
            s.push_str(text)
        }
    }
    if let Some(calls) = delta["tool_calls"].as_array() {
        for (i, call) in calls.iter().enumerate() {
            let index = call["index"].as_u64().unwrap_or(i as u64).to_string();
            let dest = &mut output["tool_calls"][index];
            if !call["id"].is_null() {
                dest["id"] = call["id"].clone()
            }
            for key in ["name", "arguments"] {
                if let Some(part) = call["function"][key].as_str() {
                    match &mut dest["function"][key] {
                        V::String(s) => s.push_str(part),
                        other => *other = json!(part),
                    }
                }
            }
        }
    }
}

#[test]
fn migrates_legacy_calls_and_recovers_interrupted_tools() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("../../schema.sql")).unwrap();
    let history = json!({"messages":[],"traces":{"0":[
        {"name":"search_jobs","input":{"query":"后端"},"output":{"total":5}},
        {"name":"get_job","input":{"id":42},"error":"failed"}
    ]}});
    db.execute(
        "INSERT INTO assistant_sessions VALUES('s','demo',?,1)",
        [history.to_string()],
    )
    .unwrap();
    let migrate = || {
        let tx = db.unchecked_transaction().unwrap();
        upgrade(&tx).unwrap();
        tx.commit().unwrap();
    };
    migrate();
    migrate();
    let restored = read(&db, "s").unwrap();
    assert_eq!(restored["traces"]["0"].as_array().unwrap().len(), 2);
    assert_eq!(restored["traces"]["0"][0]["output"]["total"], 5);
    assert_eq!(restored["traces"]["0"][1]["error"], "failed");
    let mut p = json!({"session":"s","turn":2,"run_id":"test","step":1,"kind":"tool","name":"search_jobs","call_id":"call1","input":{"query":"算法"}});
    p["id"] = json!(start(&db, &p).unwrap());
    p["output"] = json!({"total":3});
    p["status"] = json!("ok");
    finish(&db, &p).unwrap();
    assert!(finish(&db, &p).is_err());
    p["call_id"] = json!("call2");
    start(&db, &p).unwrap();
    migrate();
    let next = read(&db, "s").unwrap();
    assert_eq!(next["traces"]["2"][0]["callId"], "call1");
    assert!(next["traces"]["2"][0]["durationMs"].is_i64());
    assert_eq!(next["traces"]["2"][1]["status"], "interrupted");
    db.execute("DELETE FROM assistant_sessions", []).unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM agent_trace", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn records_streamed_tool_calls_and_usage() {
    let mut out = json!({"content":""});
    for part in [
        json!({"id":"model1","choices":[{"delta":{"content":"结果","reasoning_content":"private","tool_calls":[{"index":0,"id":"call1","function":{"name":"search_jobs","arguments":"{"}}]}}]}),
        json!({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"}"}}]},"finish_reason":"tool_calls"}]}),
        json!({"usage":{"total_tokens":22},"choices":[]}),
    ] {
        collect(&mut out, &format!("data: {part}\n"))
    }
    assert_eq!(out["tool_calls"]["0"]["function"]["arguments"], "{}");
    assert_eq!(out["usage"]["total_tokens"], 22);
    assert_eq!(out["content"], "结果");
    assert!(!out.to_string().contains("private"));
}

#[test]
fn recovery_tracks_latest_attempt_and_committed_work_only() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("../../schema.sql")).unwrap();
    let history = json!({"messages":[{"role":"user","content":"test"},{"role":"assistant","content":"partial"}]});
    db.execute("INSERT INTO assistant_sessions VALUES('s','demo',?,1)", [history.to_string()]).unwrap();
    db.execute_batch("INSERT INTO agent_trace(session,turn,run_id,kind,name,status,error) VALUES
        ('s',0,'a','run','assistant','error','generic'),
        ('s',0,'a','model','model','error','timed out reading response');").unwrap();
    let state = || read(&db, "s").unwrap()["recovery"].clone();
    assert_eq!(state(), json!({"turn":0,"runId":"a","reason":"timeout"}));
    db.execute("UPDATE agent_trace SET error='https://example.invalid?key=private: status code 400' WHERE kind='model'", []).unwrap();
    let old = read(&db, "s").unwrap();
    assert_eq!(old["traces"]["0"][0]["httpStatus"], 400);
    assert!(!old.to_string().contains("private"));
    assert_eq!(state(), json!({"turn":0,"runId":"a","reason":"rejected"}));
    db.execute_batch("INSERT INTO agent_trace(session,turn,run_id,kind,name,status,call_id,input) VALUES
        ('s',0,'b','run','assistant','running',NULL,NULL),
        ('s',0,'b','tool','create_apply_plan','running','call1','{}'),
        ('s',0,'b','confirmation','create_apply_plan','ok','call1','{\"request\":\"plan\"}');").unwrap();
    assert!(state().is_null());
    let tx = db.unchecked_transaction().unwrap();
    upgrade(&tx).unwrap();
    tx.commit().unwrap();
    assert_eq!(state(), json!({"turn":0,"runId":"b","reason":"interrupted"}));
    db.execute_batch("INSERT INTO operation_log(session,request,action,reason,before_json,after_json,receipt)
        VALUES('s','plan','create_apply_plan','test','[]','[]','{}');").unwrap();
    assert_eq!(state()["planId"], "plan");
    db.execute_batch("INSERT INTO agent_trace(session,turn,run_id,kind,name,status)
        VALUES('s',0,'c','run','assistant','cancelled');").unwrap();
    assert_eq!(state()["reason"], "cancelled");
    assert_eq!(state()["planId"], "plan");
    db.execute("UPDATE agent_trace SET status='ok' WHERE run_id='c'", []).unwrap();
    assert!(state().is_null());
    db.execute_batch("UPDATE agent_trace SET status='error' WHERE run_id='c';
        UPDATE assistant_sessions SET history=json_insert(history,'$.messages[#]',json_object('role','user','content','next'));").unwrap();
    assert!(state().is_null());
}
