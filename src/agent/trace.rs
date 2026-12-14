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

pub(crate) fn read(db: &Connection, session: &str) -> ResultV {
    let raw: String = db.query_row(
        "SELECT history FROM assistant_sessions WHERE id=?",
        [session],
        |r| r.get(0),
    )?;
    let mut history: V = serde_json::from_str(&raw)?;
    let mut q=db.prepare("SELECT turn,json_object('name',name,'input',json(input),'output',json(output),'error',error,
       'callId',call_id,'status',status,'durationMs',duration_ms,'cached',cached)
       FROM agent_trace WHERE session=? AND kind='tool' ORDER BY id")?;
    let mut rows = q.query([session])?;
    let mut groups = json!({});
    while let Some(row) = rows.next()? {
        let turn = row.get::<_, i64>(0)?.to_string();
        let item: V = serde_json::from_str(&row.get::<_, String>(1)?)?;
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
    Ok(history)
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
    if let Some(message) = chunk["error"]["message"].as_str() {
        output["error"] = json!(message)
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
