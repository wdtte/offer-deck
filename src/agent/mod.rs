use super::{inbox, json, params, Connection, ResultV, V};
use rusqlite::OptionalExtension;
pub(crate) mod changes;
pub(crate) mod trace;
pub(crate) mod fts;
pub(super) mod rules;
#[cfg(test)]
mod tests;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
fn field<'a>(p: &'a V, k: &str) -> &'a str {
    p[k].as_str().unwrap_or("").trim()
}
fn parse_salary(source: &str) -> Option<(f64, f64, Option<u32>)> {
    let raw = source
        .to_lowercase()
        .replace(' ', "")
        .replace(['~', '至', '–', '—'], "-");
    let (pay, suffix) = raw.split_once('·').unwrap_or((&raw, ""));
    let amount = pay.strip_suffix('k')?;
    let (low, high) = amount.split_once('-').unwrap_or((amount, amount));
    let low = low.trim_end_matches('k').parse::<f64>().ok()?;
    let high = high.parse::<f64>().ok()?;
    if !(low > 0. && high >= low && high.is_finite()) {
        return None;
    }
    let months = suffix
        .strip_suffix('薪')
        .and_then(|s| s.parse().ok())
        .filter(|m| *m >= 12);
    Some((low, high, months))
}

// Called inside the ingestion transaction, or once on startup for old and changed rows.
pub(super) fn salary(db: &Connection, key: Option<&str>) -> Result<()> {
    let condition = if key.is_some() {
        "j.platform='boss' AND j.job_key=?1"
    } else {
        "?1 IS NULL"
    };
    let mut q = db.prepare_cached(&format!(
        "SELECT j.id,j.salary FROM jobs j LEFT JOIN job_enrichment e ON j.id=e.job_id
     WHERE {condition} AND (e.job_id IS NULL OR e.salary_source IS NOT j.salary)"
    ))?;
    let rows = q
        .query_map([key], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut save=db.prepare_cached("INSERT INTO job_enrichment(job_id,salary_source,salary_min,salary_max,months) VALUES(?,?,?,?,?)
     ON CONFLICT(job_id) DO UPDATE SET salary_source=excluded.salary_source,salary_min=excluded.salary_min,salary_max=excluded.salary_max,months=excluded.months")?;
    for (id, source) in rows {
        let pay = source.as_deref().and_then(parse_salary);
        save.execute(params![
            id,
            source,
            pay.map(|v| v.0),
            pay.map(|v| v.1),
            pay.and_then(|v| v.2)
        ])?;
    }
    Ok(())
}

const SCOPE:&str=", scoped AS (
 SELECT b.*,e.salary_min,e.salary_max,e.months,e.summary,e.seniority,e.tech_tags,s.note,s.reason,s.tags user_tags,
 CASE WHEN b.state NOT IN ('new','draft') THEN b.state
 WHEN EXISTS(SELECT 1 FROM apply_plan_items a JOIN apply_plans p ON p.id=a.plan_id WHERE p.session=?1 AND a.job_id=b.id AND a.status='pending') THEN 'planned'
 WHEN EXISTS(SELECT 1 FROM assistant_jobs WHERE session=?1 AND kind='pool' AND job=b.id) THEN 'candidate'
 ELSE b.state END phase,
 (b.unavailable OR b.last_seen_at<datetime('now','-30 days')) expired
 FROM base b LEFT JOIN job_state s ON s.job_id=b.id LEFT JOIN job_enrichment e ON e.job_id=b.id
)";
fn scope() -> String {
    format!("{}{SCOPE}", inbox::BASE)
}
const HITS:&str=", hits AS (
 SELECT * FROM scoped j WHERE
 (?3 IS NULL OR id IN (SELECT value FROM json_each(?3)))
 AND CASE WHEN json_array_length(?2,'$.status')>0 THEN phase IN (SELECT value FROM json_each(?2,'$.status')) ELSE phase!='ignored' END
 AND (json_extract(?2,'$.salary_min_gte') IS NULL OR salary_min>=json_extract(?2,'$.salary_min_gte'))
 AND (json_extract(?2,'$.collected_after') IS NULL OR collected_at>=datetime(json_extract(?2,'$.collected_after'),'utc'))
 AND instr(lower(company),lower(coalesce(json_extract(?2,'$.company'),'')))
 AND instr(lower(coalesce(location,'')),lower(coalesce(json_extract(?2,'$.location'),'')))
 AND (NOT EXISTS(SELECT 1 FROM json_each(?2,'$.titles')) OR EXISTS(SELECT 1 FROM json_each(?2,'$.titles') WHERE instr(lower(title),lower(value))))
 AND NOT EXISTS(SELECT 1 FROM json_each(?2,'$.exclude_titles') WHERE instr(lower(title),lower(value)))
 AND (NOT EXISTS(SELECT 1 FROM json_each(?2,'$.experiences')) OR EXISTS(
   SELECT 1 FROM json_each(?2,'$.experiences') WHERE replace(j.experience,' ','')=replace(value,' ','')))
 AND (NOT EXISTS(SELECT 1 FROM json_each(?2,'$.cities')) OR EXISTS(SELECT 1 FROM json_each(?2,'$.cities') WHERE instr(lower(location),lower(value))))
 AND NOT EXISTS(SELECT 1 FROM json_each(?2,'$.keywords') WHERE NOT instr(lower(concat_ws(' ',title,company,experience,description,location)),lower(value)))
 AND NOT EXISTS(SELECT 1 FROM json_each(?2,'$.exclude') WHERE instr(lower(concat_ws(' ',title,company,experience,description,location)),lower(value)))
 AND NOT EXISTS(SELECT 1 FROM json_each(?2,'$.tags') f WHERE lower(f.value) NOT IN (
 SELECT lower(tag) FROM job_tags WHERE job_id=j.id UNION SELECT lower(value) FROM json_each(j.user_tags) UNION SELECT lower(value) FROM json_each(j.tech_tags)))
)";
const ROW:&str="json_object('id',id,'title',substr(title,1,100),'company',substr(company,1,60),'location',substr(location,1,60),'salary',substr(salary,1,40),
 'collectedMinute',strftime('%Y-%m-%d %H:%M',collected_at,'localtime'),
 'activityMinute',CASE WHEN activity_label!='未知' THEN strftime('%Y-%m-%d %H:%M',observed_at,'unixepoch','localtime') END,'activityLabel',activity_label,'recruiterName',display_name,'recruiterRole',role,'status',phase,'maybe_expired',expired,'experience',substr(experience,1,48),'salary_min',salary_min,'months',months,'url',url)";
fn set_ids(db: &Connection, session: &str, key: &str) -> Result<String> {
    match key {
        "pool" | "results" => Ok(db.query_row(
            "SELECT json_group_array(job) FROM assistant_jobs WHERE session=? AND kind=?",
            params![session, key],
            |r| r.get(0),
        )?),
        _ => db
            .query_row(
                "SELECT ids FROM result_sets WHERE session=? AND id=?",
                params![session, key],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| "结果集不存在或不属于当前会话，请重新查询".into()),
    }
}
pub(crate) fn date(db: &Connection, s: &str) -> Result<()> {
    if s.len() != 10
        || !db.query_row("SELECT date(?1,'+0 days') IS ?1", [s], |r| {
            r.get::<_, bool>(0)
        })?
    {
        return Err("请使用有效日期，如 2026-12-01".into());
    }
    Ok(())
}
fn search(db: &Connection, session: &str, name: &str, a: &V) -> ResultV {
    let source = field(a, "result_set_id");
    let ids = if !source.is_empty() {
        Some(set_ids(db, session, source)?)
    } else {
        a["scope_ids"].as_array().map(|ids| json!(ids).to_string())
    };
    let filters = &a["filters"];
    if let Some(d) = filters["collected_after"].as_str() {
        date(db, d)?
    }
    let mut sql = format!("{}{HITS}", scope());
    let f = filters.to_string();
    let mut result = json!({});
    let rule;
    let mut bindings: Vec<&dyn rusqlite::ToSql> = vec![&session, &f, &ids];
    if name == "classify_jobs" {
        if a.get("rule").is_some() {
            return Err("请直接调用 classify_jobs，无需传规则名".into());
        }
        let patterns = rules::patterns(db)?;
        rule = patterns.to_string();
        sql.push_str(", classified AS (SELECT *, json_array_length(?4,'$.include')=0 OR EXISTS(SELECT 1 FROM json_each(?4,'$.include') WHERE lower(title) GLOB lower(value)) positive,
             EXISTS(SELECT 1 FROM json_each(?4,'$.exclude') WHERE lower(title) GLOB lower(value)) negative FROM hits)");
        bindings.push(&rule);
        let args = bindings.as_slice();
        let (total,excluded):(usize,usize)=db.query_row(&format!("{sql} SELECT count(*),count(*) FILTER(WHERE positive AND negative) FROM classified"),args,|r|Ok((r.get(0)?,r.get(1)?)))?;
        result = json!({"examined":total,"excluded":excluded});
        sql.push_str(", selected AS (SELECT * FROM classified WHERE positive AND NOT negative)");
    } else {
        sql.push_str(", selected AS (SELECT * FROM hits)");
    }
    if name == "aggregate_jobs" {
        let args = bindings.as_slice();
        let key = field(a, "group_by");
        let total: i64 = db.query_row(&format!("{sql} SELECT count(*) FROM hits"), args, |r| {
            r.get(0)
        })?;
        let group=match key{
            "company"=>"company","location"=>"location","status"=>"phase","experience"=>"experience","seniority"=>"seniority",
            "salary"=>"CASE WHEN salary_min IS NULL THEN '未知' WHEN salary_min<10 THEN '<10K' WHEN salary_min<20 THEN '10–<20K' WHEN salary_min<30 THEN '20–<30K' ELSE '30K+' END",
            "total"=>"'全部'","tags"=>"tag",
            _=>return Err("请选择公司、地点、标签、经验、资历、薪资、状态或总数".into())
        };
        if key == "tags" {
            sql.push_str(", buckets AS (SELECT h.id,t.tag COLLATE NOCASE tag FROM hits h JOIN job_tags t ON t.job_id=h.id
              UNION ALL SELECT h.id,t.value FROM hits h,json_each(h.user_tags) t
              UNION ALL SELECT h.id,t.value FROM hits h,json_each(h.tech_tags) t)");
        } else {
            sql.push_str(", buckets AS (SELECT * FROM hits)")
        }
        let offset = (a["page"].as_u64().unwrap_or(1).clamp(1, 100000) - 1) * 20;
        let groups=inbox::records(db.prepare(&format!("{sql}, grouped AS (SELECT coalesce(nullif({group},''),'未知') COLLATE NOCASE label,count(DISTINCT id) n FROM buckets GROUP BY label)
          SELECT json_object('key',substr(label,1,80),'count',n) FROM grouped ORDER BY n DESC,label LIMIT 21 OFFSET {offset}"))?,args)?;
        let items = groups.as_array().unwrap();
        return Ok(
            json!({"total":total,"groups":items.iter().take(20).collect::<Vec<_>>(),"more":items.len()>20,"group_by":key}),
        );
    }
    let query = field(a, "query");
    let ranked = name == "search_jobs" && !query.is_empty();
    let expression;
    let join = if ranked {
        expression = fts::expression(query)?;
        bindings.push(&expression);
        "JOIN (SELECT rowid AS job, bm25(jobs_fts,8.0,5.0,2.0,1.0) score FROM jobs_fts WHERE jobs_fts MATCH ?4) ranks ON ranks.job=selected.id"
    } else {
        ""
    };
    let args = bindings.as_slice();
    let order = match field(a, "sort") {
        "" | "relevance" if ranked => "score ASC,activity_rank,CASE WHEN activity_label!='未知' THEN observed_at/60 END DESC,substr(collected_at,1,16) DESC,id DESC",
        "relevance" => return Err("按相关性排序需要提供 query".into()),
        "activity" => "activity_rank,CASE WHEN activity_label!='未知' THEN observed_at/60 END DESC,substr(collected_at,1,16) DESC,id DESC",
        "salary_min desc" => "salary_min DESC,id DESC",
        "last_seen_at desc" => "last_seen_at DESC,id DESC",
        "" | "collected_at desc" => "collected_at DESC,id DESC",
        "collected_at asc" => "collected_at,id",
        _ => return Err("不支持的排序方式，请按采集时间或薪资排序".into()),
    };
    let rows = inbox::records(
        db.prepare(&format!(
            "{sql} SELECT {ROW} FROM selected {join} ORDER BY {order}"
        ))?,
        args,
    )?;
    let ids = rows
        .as_array()
        .unwrap()
        .iter()
        .map(|r| &r["id"])
        .collect::<Vec<_>>();
    let handle = format!("rs_{}", uuid::Uuid::new_v4());
    let list = json!(ids).to_string();
    db.execute(
        "INSERT INTO result_sets(id,session,ids) VALUES(?,?,?)",
        params![handle, session, list],
    )?;
    activate(db, session, &list)?;
    result["result_set_id"] = json!(handle);
    result["total"] = json!(ids.len());
    result["rows"] = rows;
    Ok(result)
}
fn activate(db: &Connection, session: &str, ids: &str) -> Result<()> {
    db.execute(
        "DELETE FROM assistant_jobs WHERE session=? AND kind='results'",
        [session],
    )?;
    db.execute(
        "INSERT INTO assistant_jobs(session,kind,job) SELECT ?,'results',value FROM json_each(?)",
        params![session, ids],
    )?;
    Ok(())
}
fn show(db: &Connection, session: &str, a: &V) -> ResultV {
    let key = field(a, "result_set_id");
    let ids = set_ids(db, session, key)?;
    let rows=inbox::records(db.prepare(&format!("{} SELECT {ROW} FROM scoped j JOIN (SELECT key,value FROM json_each(?2)) x ON x.value=j.id WHERE (?3 OR phase!='ignored') ORDER BY x.key",scope()))?,params![session,ids,a["include_ignored"]==true])?;
    if a["activate"] == true {
        activate(
            db,
            session,
            &json!(rows
                .as_array()
                .unwrap()
                .iter()
                .map(|r| &r["id"])
                .collect::<Vec<_>>())
            .to_string(),
        )?
    }
    Ok(json!({"rows":rows,"total":rows.as_array().unwrap().len(),"result_set_id":key}))
}
fn detail(db: &Connection, session: &str, a: &V) -> ResultV {
    let id = a["id"].as_i64().ok_or("请指定岗位编号")?;
    let limit = a["max_chars"].as_i64().unwrap_or(1600).clamp(1, 4000);
    let raw:String=db.query_row(&format!("{} SELECT json_patch({ROW},json_object('description',substr(description,1,?3),'truncated',length(description)>?3,
        'last_seen_at',last_seen_at,'collected_at',collected_at,'salary_max',salary_max,'summary',summary,'seniority',seniority,'tech_tags',json(tech_tags),
        'tags',json(user_tags),'note',note,'reason',reason,'skills',(SELECT json_group_array(tag) FROM job_tags WHERE job_id=scoped.id))) FROM scoped WHERE id=?2",scope()),params![session,id,limit],|r|r.get(0)).optional()?.ok_or("岗位不存在，请先搜索")?;
    Ok(serde_json::from_str(&raw)?)
}
pub(super) fn run(db: &Connection, p: &V) -> ResultV {
    let session = field(p, "session");
    let name = field(p, "name");
    let a = &p["args"];
    let tx = db.unchecked_transaction()?;
    let out = match name {
        "sync_status" => {
            let (day, added): (String, i64) = tx.query_row(
                "WITH clock AS (SELECT date('now','+8 hours') AS day)
                 SELECT day, (SELECT count(*) FROM jobs
                 WHERE collected_at >= datetime(day,'-8 hours')
                 AND collected_at < datetime(day,'+1 day','-8 hours')) FROM clock",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let active = crate::DISCOVERY.lock().unwrap().update(None, false);
            json!({"day":day,"added":added,"active":active})
        }
        "context" => {
            let stats:String=db.query_row(&format!("{} SELECT json_group_object(phase,n) FROM (SELECT phase,count(*) n FROM scoped GROUP BY phase)",scope()),[session],|r|r.get(0))?;
            let counts: V = serde_json::from_str(&stats)?;
            json!({"total":counts.as_object().unwrap().values().filter_map(V::as_i64).sum::<i64>(),"counts":counts})
        }
        "search_jobs" | "aggregate_jobs" | "classify_jobs" => search(db, session, name, a)?,
        "show_results" => show(db, session, a)?,
        "get_job" => detail(db, session, a)?,
        "get_plan" => changes::plan(db, session, a)?,
        _ => {
            let output = changes::apply(db, session, name, a, p)?;
            if p["commit"] != true {
                return Ok(output);
            }
            fts::flush(&tx)?;
            output
        }
    };
    tx.commit()?;
    Ok(out)
}
