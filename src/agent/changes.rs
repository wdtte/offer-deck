use super::*;

pub(super) fn plan(db: &Connection, session: &str, a: &V) -> ResultV {
    let key = field(a, "plan_id");
    let info:String=db.query_row("SELECT json_object('plan_id',id,'start_date',starts,'end_date',ends,'daily',daily,'weekly',weekly,'rule',rule,'reason',reason)
    FROM apply_plans WHERE session=?1 AND (?2='' OR id=?2) ORDER BY rowid DESC LIMIT 1",params![session,key],|r|r.get(0)).optional()?.ok_or("没有找到该计划，请先从候选创建计划")?;
    let mut info: V = serde_json::from_str(&info)?;
    info["rows"]=inbox::records(db.prepare("SELECT json_object('id',j.id,'title',j.title,'company',j.company,'salary',j.salary,'url',j.url,
    'scheduled_date',a.scheduled_date,'priority',a.priority,'status',a.status,'item_id',a.id,
    'greeting',coalesce(a.greeting,(SELECT draft FROM assistant_jobs WHERE kind='pool' AND session=?2 AND job=j.id),j.body,''),
    'attach',json(CASE WHEN (SELECT attach FROM plan_options WHERE item=a.id) THEN 'true' ELSE 'false' END))
    FROM apply_plan_items a JOIN jobs j ON j.id=a.job_id WHERE a.plan_id=?1 ORDER BY a.scheduled_date,a.priority,a.id")?,[field(&info,"plan_id"),session])?;
    info["total"] = json!(info["rows"].as_array().unwrap().len());
    Ok(info)
}

fn targets(db: &Connection, s: &str, a: &V, name: &str) -> Result<Vec<i64>> {
    if name == "update_plan_item" {
        return Ok(vec![db.query_row("SELECT job_id FROM apply_plan_items i JOIN apply_plans p ON p.id=i.plan_id WHERE p.session=? AND i.id=?",params![s,a["item_id"].as_i64()],|r|r.get(0)).optional()?.ok_or("计划项不存在，请重新查看计划")?]);
    }
    let t = &a["target"];
    let source = field(t, "result_set_id");
    let mut ids: Vec<i64> = if !source.is_empty() {
        serde_json::from_str(&set_ids(db, s, source)?)?
    } else if name == "create_apply_plan" && t.is_null() {
        serde_json::from_str(&set_ids(db, s, "pool")?)?
    } else {
        serde_json::from_value(t["job_ids"].clone()).map_err(|_| "请指定岗位或本会话结果集")?
    };
    let except: Vec<i64> = serde_json::from_value(t["except_ids"].clone()).unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    ids.retain(|id| !except.contains(id) && seen.insert(*id));
    if ids.is_empty() {
        return Err("没有选中岗位，请先查询或加入候选".into());
    }
    if !t["job_ids"].is_null() {
        let count:usize=db.query_row("SELECT count(DISTINCT job) FROM assistant_jobs WHERE session=? AND job IN (SELECT value FROM json_each(?))",params![s,json!(ids).to_string()],|r|r.get(0))?;
        if count != ids.len() {
            return Err("岗位不在当前结果或候选中，请先查询".into());
        }
    }
    Ok(ids)
}

// Snapshot only editable data, plus facts needed to reject stale confirmations.
fn snapshot(db: &Connection, s: &str, ids: &[i64]) -> ResultV {
    let sql=format!("{} SELECT json_object('id',j.id,'title',j.title,'company',j.company,'phase',phase,'salary',salary,
    'ignored',j.ignored,
    'pool',(SELECT json_object('draft',draft) FROM assistant_jobs WHERE session=?1 AND kind='pool' AND job=j.id),
    'state',(SELECT json_object('status',status,'reason',reason,'note',note,'tags',tags) FROM job_state WHERE job_id=j.id),
    'enrichment',json_object('tech_tags',tech_tags,'summary',summary,'seniority',seniority),
    'items',(SELECT json_group_array(json_patch(json_object('id',a.id,'plan',a.plan_id,'date',scheduled_date,'priority',priority,'status',a.status),json_object('greeting',a.greeting,'attach',(SELECT json(CASE WHEN attach THEN 'true' ELSE 'false' END) FROM plan_options WHERE item=a.id))) ORDER BY a.id)
       FROM apply_plan_items a JOIN apply_plans p ON p.id=a.plan_id WHERE p.session=?1 AND a.job_id=j.id))
    FROM scoped j JOIN (SELECT key,value FROM json_each(?2)) x ON x.value=j.id ORDER BY x.key",scope());
    inbox::records(db.prepare(&sql)?, params![s, json!(ids).to_string()])
}
fn restore(db: &Connection, s: &str, before: &V, after: &V) -> Result<()> {
    for (r, old) in before
        .as_array()
        .unwrap()
        .iter()
        .zip(after.as_array().unwrap())
    {
        let id = r["id"].as_i64().ok_or("无效的历史岗位")?;
        if r["ignored"] != old["ignored"] {
            if r["ignored"] == 1 {
                db.execute("UPDATE jobs SET ignored=1 WHERE id=?", [id])?;
            } else {
                db.execute("UPDATE jobs SET ignored=0 WHERE id=?", [id])?;
            }
        }
        if r["pool"] != old["pool"] {
            db.execute(
                "DELETE FROM assistant_jobs WHERE session=? AND kind='pool' AND job=?",
                params![s, id],
            )?;
            if !r["pool"].is_null() {
                db.execute(
                    "INSERT INTO assistant_jobs VALUES(?,'pool',?,?)",
                    params![s, id, r["pool"]["draft"].as_str()],
                )?;
            }
        }
        if r["state"] != old["state"] {
            db.execute("DELETE FROM job_state WHERE job_id=?", [id])?;
            let v = &r["state"];
            if !v.is_null() {
                db.execute(
                    "INSERT INTO job_state(job_id,status,reason,note,tags) VALUES(?,?,?,?,?)",
                    params![
                        id,
                        field(v, "status"),
                        field(v, "reason"),
                        field(v, "note"),
                        field(v, "tags")
                    ],
                )?;
            }
        }
        if r["enrichment"] != old["enrichment"] {
            let e = &r["enrichment"];
            db.execute(
                "UPDATE job_enrichment SET tech_tags=?,summary=?,seniority=? WHERE job_id=?",
                params![
                    e["tech_tags"].as_str(),
                    e["summary"].as_str(),
                    e["seniority"].as_str(),
                    id
                ],
            )?;
        }
        if r["items"] != old["items"] {
            db.execute("DELETE FROM apply_plan_items WHERE job_id=? AND plan_id IN (SELECT id FROM apply_plans WHERE session=?)",params![id,s])?;
            for item in r["items"].as_array().unwrap() {
                db.execute(
                    "INSERT INTO apply_plan_items VALUES(?,?,?,?,?,?,?)",
                    params![
                        item["id"].as_i64(),
                        field(item, "plan"),
                        id,
                        field(item, "date"),
                        item["priority"].as_i64(),
                        field(item, "status"), item["greeting"].as_str()
                    ],
                )?;
                if let Some(attach) = item["attach"].as_bool() {
                    db.execute("INSERT OR REPLACE INTO plan_options(item,attach) VALUES(?,?)",
                        params![item["id"].as_i64(), attach])?;
                }
            }
        }
    }
    Ok(())
}
fn undo(db: &Connection, s: &str) -> ResultV {
    let (op,action,b,a,receipt):(i64,String,String,String,String)=db.query_row("SELECT id,action,before_json,after_json,receipt FROM operation_log WHERE session=? AND undone=0 AND action!='undo_last_operation' ORDER BY id DESC LIMIT 1",[s],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional()?.ok_or("当前会话没有可撤销的操作")?;
    let before: V = serde_json::from_str(&b)?;
    let after: V = serde_json::from_str(&a)?;
    let ids = after
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["id"].as_i64().unwrap())
        .collect::<Vec<_>>();
    if snapshot(db, s, &ids)? != after {
        return Err("岗位、草稿或计划已变化，无法安全撤销，请重新查看".into());
    }
    restore(db, s, &before, &after)?;
    if action == "create_apply_plan" {
        let info: V = serde_json::from_str(&receipt)?;
        db.execute(
            "DELETE FROM apply_plans WHERE id=? AND session=?",
            params![field(&info, "plan_id"), s],
        )?;
    }
    db.execute("UPDATE operation_log SET undone=1 WHERE id=?", [op])?;
    Ok(json!({"action":action,"operation":op,"before":after,"after":before}))
}
fn schedule(db: &Connection, s: &str, key: &str, a: &V, ids: &[i64]) -> Result<()> {
    let start = field(a, "start_date");
    let end = field(a, "end_date");
    date(db, start)?;
    date(db, end)?;
    let daily = a["daily"]
        .as_i64()
        .filter(|n| (1..=150).contains(n))
        .ok_or("每天安排 1 到 150 个岗位")?;
    let weekly = a["weekly"].as_i64().unwrap_or(7 * daily);
    if weekly < 1 || start > end {
        return Err("请核对每周数量与起止日期".into());
    }
    let order = match field(a, "rule") {
        "salary" => "e.salary_min DESC,j.id DESC",
        "recent" => "j.collected_at DESC,j.id DESC",
        "selection" => "x.key",
        _ => return Err("优先级请选择 salary、recent 或 selection".into()),
    };
    db.execute(
        "INSERT INTO apply_plans VALUES(?,?,?,?,?,?,?,?)",
        params![
            key,
            s,
            start,
            end,
            daily,
            weekly,
            field(a, "rule"),
            field(a, "reason")
        ],
    )?;
    let sql = format!(
        "WITH ranked AS (SELECT j.id,row_number() OVER(ORDER BY {order})-1 n FROM jobs j
        JOIN json_each(?1) x ON x.value=j.id LEFT JOIN job_enrichment e ON j.id=e.job_id),
        dated AS (SELECT id,n,date(?2,printf('+%d days',7*(n/?3)+(n%?3)/?4)) d FROM ranked)
        INSERT INTO apply_plan_items(plan_id,job_id,scheduled_date,priority,greeting)
        SELECT ?5,id,d,n+1,'' FROM dated WHERE d<=?6 ORDER BY n"
    );
    let count = db.execute(
        &sql,
        params![
            json!(ids).to_string(),
            start,
            weekly.min(7 * daily),
            daily,
            key,
            end
        ],
    )?;
    if count != ids.len() {
        return Err(format!("当前时间窗口只能安排 {count} 条，请延长日期或缩小候选范围").into());
    }
    let attach = match a.get("attach") {
        Some(value) => value.as_bool().ok_or("简历截图选项必须为布尔值")?,
        None => false,
    };
    db.execute("INSERT INTO plan_options(item,attach) SELECT id,? FROM apply_plan_items WHERE plan_id=?",
        params![attach, key])?;
    if let Some(options) = a.get("options") {
        let mut seen = std::collections::HashSet::new();
        for option in options.as_array().ok_or("请提供逐岗位选项列表")? {
            let job = option["job_id"].as_i64().ok_or("缺少岗位编号")?;
            if !ids.contains(&job) || !seen.insert(job) {
                return Err("招呼和附件只能设置本次计划中的岗位，且不能重复".into());
            }
            let greeting = if option["use_draft"] == true {
                if option.get("greeting").is_some() {
                    return Err("请在候选草稿和专属招呼中选择一种".into());
                }
                db.query_row("SELECT trim(draft) FROM assistant_jobs WHERE session=? AND kind='pool' AND job=? AND trim(draft)!=''",
                    params![s,job], |r| r.get::<_,String>(0)).optional()?.ok_or("该候选没有可用的招呼草稿")?
            } else {
                field(option, "greeting").to_owned()
            };
            if greeting.chars().count() > 1000 {
                return Err("打招呼用语过长".into());
            }
            db.execute("UPDATE apply_plan_items SET greeting=? WHERE plan_id=? AND job_id=?",
                params![greeting,key,job])?;
            if let Some(value) = option.get("attach") {
                db.execute("UPDATE plan_options SET attach=? WHERE item=(SELECT id FROM apply_plan_items WHERE plan_id=? AND job_id=?)",
                    params![value.as_bool().ok_or("简历截图选项必须为布尔值")?,key,job])?;
            }
        }
    }
    Ok(())
}
pub(crate) fn update_item(db: &Connection, s: &str, a: &V) -> Result<()> {
    let id = a["item_id"].as_i64().ok_or("请提供计划项编号")?;
    if let Some(d) = a["scheduled_date"].as_str() {
        date(db, d)?
    }
    if db.query_row("SELECT EXISTS(SELECT 1 FROM delivery_queue WHERE item_id=? AND state!='cancelled')",[id], |r| r.get::<_,bool>(0))? {
        return Err("该计划已入队，请先核对投递状态".into());
    }
    let changed=db.execute("UPDATE apply_plan_items SET scheduled_date=coalesce(?1,scheduled_date),priority=coalesce(?2,priority),status=coalesce(?3,status)
     WHERE id=?4 AND plan_id IN (SELECT id FROM apply_plans WHERE session=?5 AND coalesce(?1,scheduled_date) BETWEEN starts AND ends)",
     params![a["scheduled_date"].as_str(),a["priority"].as_i64(),a["status"].as_str(),id,s])?;
    if changed != 1 {
        return Err("调整日期需在计划窗口内".into());
    }
    let exceeded:bool=db.query_row("WITH slots AS (SELECT i.scheduled_date d,p.daily,p.weekly,CAST((julianday(i.scheduled_date)-julianday(p.starts))/7 AS INTEGER) w FROM apply_plan_items i JOIN apply_plans p ON p.id=i.plan_id WHERE plan_id=(SELECT plan_id FROM apply_plan_items WHERE id=?) AND i.status!='removed')
     SELECT EXISTS(SELECT 1 FROM slots GROUP BY d HAVING count(*)>daily UNION ALL SELECT 1 FROM slots GROUP BY w HAVING count(*)>weekly)",[id],|r|r.get(0))?;
    if exceeded {
        return Err("超过每日或每周计划上限，请选择其他日期".into());
    }
    Ok(())
}
fn change_job(db: &Connection, s: &str, name: &str, a: &V, row: &V) -> Result<()> {
    let id = row["id"].as_i64().unwrap();
    let phase = field(row, "phase");
    match name {
        "mark_jobs" => {
            let target = field(a, "status");
            if phase == target || (phase == "planned" && target == "candidate") {
                return Ok(());
            }
            if !matches!(phase, "new" | "draft" | "candidate" | "planned")
                && !(phase == "ignored" && target == "new")
                && !(phase == "applied" && matches!(target, "replied" | "rejected"))
            {
                return Err(format!("岗位 {id} 已处理或正在投递，请缩小范围后重试").into());
            }
            if target == "ignored" {
                db.execute("UPDATE jobs SET ignored=1 WHERE id=?", [id])?;
            }
            if target == "new" {
                db.execute("UPDATE jobs SET ignored=0 WHERE id=?", [id])?;
            }
            if target == "candidate" {
                db.execute(
                    "INSERT OR IGNORE INTO assistant_jobs(session,kind,job) VALUES(?,'pool',?)",
                    params![s, id],
                )?;
            } else {
                db.execute(
                    "DELETE FROM assistant_jobs WHERE session=? AND job=? AND kind='pool'",
                    params![s, id],
                )?;
            }
            let item = if target == "applied" {
                "done"
            } else {
                "removed"
            };
            db.execute("UPDATE apply_plan_items SET status=? WHERE job_id=? AND status='pending' AND plan_id IN (SELECT id FROM apply_plans WHERE session=?)",params![item,id,s])?;
            let manual = match target {
                "applied" | "replied" | "rejected" => target,
                "new" | "candidate" | "ignored" => "new",
                _ => return Err("无效状态".into()),
            };
            db.execute("INSERT INTO job_state(job_id,status,reason) VALUES(?,?,?) ON CONFLICT(job_id) DO UPDATE SET status=excluded.status,reason=excluded.reason,updated_at=CURRENT_TIMESTAMP",params![id,manual,field(a,"reason")])?;
        }
        "add_note" => {
            let note = field(a, "note");
            if note.is_empty() {
                return Err("备注不能为空".into());
            }
            db.execute("INSERT INTO job_state(job_id,note) VALUES(?,?) ON CONFLICT(job_id) DO UPDATE SET note=excluded.note,updated_at=CURRENT_TIMESTAMP",params![id,note])?;
        }
        "tag_jobs" => {
            let tags = a["tags"].as_array().ok_or("请提供标签")?;
            db.execute("INSERT INTO job_state(job_id,tags) VALUES(?1,?2) ON CONFLICT(job_id) DO UPDATE SET tags=(SELECT json_group_array(value) FROM (SELECT value FROM json_each(job_state.tags) UNION SELECT value FROM json_each(?2))),updated_at=CURRENT_TIMESTAMP",params![id,json!(tags).to_string()])?;
        }
        "enrich_jobs" => {
            let e = a["items"]
                .as_array()
                .and_then(|arr| arr.iter().find(|e| e["id"] == id))
                .ok_or("缺少该岗位的提取结果")?;
            let evidence = field(e, "evidence");
            let n=db.execute("UPDATE job_enrichment SET tech_tags=?,seniority=?,summary=? WHERE job_id=? AND EXISTS(SELECT 1 FROM jobs WHERE id=? AND instr(description,?)>0)",params![e["tech_tags"].to_string(),field(e,"seniority"),field(e,"summary"),id,id,evidence])?;
            if evidence.is_empty() || n != 1 {
                return Err(format!("岗位 {id} 缺少 JD 原文依据，请先 get_job 核对").into());
            }
        }
        _ => return Err("未知工具".into()),
    }
    Ok(())
}

pub(super) fn apply(db: &Connection, s: &str, name: &str, a: &V, p: &V) -> ResultV {
    let request = field(p, "request");
    if request.is_empty() || s.is_empty() {
        return Err("缺少会话或请求标识".into());
    }
    if let Some(receipt) = db
        .query_row(
            "SELECT receipt FROM operation_log WHERE session=? AND request=?",
            params![s, request],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        return Ok(serde_json::from_str(&receipt)?);
    }
    if name != "undo_last_operation" && field(a, "reason").is_empty() {
        return Err("请说明本次操作理由".into());
    }
    let mut result = json!({});
    let (before, after) = if name == "undo_last_operation" {
        let mut u = undo(db, s)?;
        let pair = (u["before"].take(), u["after"].take());
        result = u;
        pair
    } else {
        let ids = targets(db, s, a, name)?;
        let before = snapshot(db, s, &ids)?;
        let rows = before.as_array().unwrap();
        if rows.len() != ids.len() {
            return Err("岗位已变化，请重新查询".into());
        }
        match name {
            "create_apply_plan" => {
                if rows.iter().any(|r| r["phase"] != "candidate") {
                    return Err("只能安排未排期的候选，请先确认候选并排除已计划岗位".into());
                }
                schedule(db, s, request, a, &ids)?;
                result["plan_id"] = json!(request);
            }
            "update_plan_item" => {
                if a["status"] == "pending"
                    && rows[0]["phase"] != "candidate"
                    && !rows[0]["items"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|item| item["id"] == a["item_id"] && item["status"] == "pending")
                {
                    return Err("请先恢复候选并确认没有其他待完成计划".into());
                }
                update_item(db, s, a)?;
                result["plan_id"] = json!(db.query_row(
                    "SELECT plan_id FROM apply_plan_items WHERE id=?",
                    [a["item_id"].as_i64()],
                    |r| r.get::<_, String>(0)
                )?);
            }
            _ => {
                for row in rows {
                    change_job(db, s, name, a, row)?
                }
            }
        }
        (before, snapshot(db, s, &ids)?)
    };
    let mut rows=before.as_array().unwrap().iter().zip(after.as_array().unwrap()).filter(|(b,a)|b!=a)
        .map(|(b,a)|json!({"id":b["id"],"title":b["title"],"company":b["company"],"from":b["phase"],"to":a["phase"],"items":a["items"]})).collect::<Vec<_>>();
    if name == "create_apply_plan" {
        rows.sort_by_key(|row| {
            row["items"]
                .as_array()
                .unwrap()
                .iter()
                .find(|item| item["plan"] == request)
                .and_then(|item| item["priority"].as_i64())
        });
    }
    result["changed"] = json!(rows.len());
    if p["commit"] != true {
        result["rows"] = json!(rows);
        result["expected"] = json!([before, after]);
        return Ok(result);
    }
    if a["dry_run"] == true
        || p["expected"][0] != before
        || p["expected"][1] != after
        || p["operation"] != result["operation"]
    {
        return Err("预览已过期，请重新核对岗位和变更内容".into());
    }
    if rows.is_empty() {
        return Ok(result);
    }
    db.execute("INSERT INTO operation_log(session,request,action,reason,before_json,after_json,receipt) VALUES(?,?,?,?,?,?,?)",params![s,request,name,field(a,"reason"),before.to_string(),after.to_string(),result.to_string()])?;
    Ok(result)
}
