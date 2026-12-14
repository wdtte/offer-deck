use super::*;
use rusqlite::{
    hooks::{AuthAction, AuthContext, Authorization},
    limits::Limit,
    types::ValueRef,
    OpenFlags,
};
use std::time::Duration;

pub(super) fn query(db: &Connection, a: &V) -> ResultV {
    let sql = field(a, "sql").trim_end_matches(';');
    if sql.len() > 1500 || sql.contains(';') || !sql.to_ascii_lowercase().starts_with("select ") {
        return Err("只接受单条 SELECT 查询，限 jobs、job_tags 和 job_enrichment".into());
    }
    let db = Connection::open_with_flags(
        db.path().ok_or("缺少数据库路径")?,
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    db.busy_timeout(Duration::from_millis(250))?;
    db.set_limit(Limit::SQLITE_LIMIT_LENGTH, 100000);
    db.set_limit(Limit::SQLITE_LIMIT_EXPR_DEPTH, 25);
    db.set_limit(Limit::SQLITE_LIMIT_COLUMN, 40);
    db.set_limit(Limit::SQLITE_LIMIT_VARIABLE_NUMBER, 0);
    let start = std::time::Instant::now();
    db.progress_handler(
        1000,
        Some(move || start.elapsed() > Duration::from_millis(300)),
    );
    db.authorizer(Some(|ctx: AuthContext<'_>| match ctx.action {
        AuthAction::Select => Authorization::Allow,
        // Keep the original public job columns explicit as jobs now also contains private drafts.
        AuthAction::Read {
            table_name: "jobs",
            column_name: "" | "id" | "platform" | "url" | "title" | "company" | "salary"
                | "location" | "experience" | "collected_at" | "last_seen_at",
        } => Authorization::Allow,
        AuthAction::Read { table_name: "job_tags" | "job_enrichment", .. } => Authorization::Allow,
        AuthAction::Function { function_name }
            if matches!(
                function_name,
                "count"
                    | "min"
                    | "max"
                    | "sum"
                    | "avg"
                    | "round"
                    | "date"
                    | "lower"
                    | "like"
                    | "instr"
                    | "substr"
                    | "length"
                    | "coalesce"
            ) =>
        {
            Authorization::Allow
        }
        _ => Authorization::Deny,
    }));
    let mut stmt = db.prepare(&format!("SELECT * FROM ({sql}) LIMIT 20"))?;
    let cols = stmt
        .column_names()
        .iter()
        .map(|s| s.chars().take(48).collect::<String>())
        .collect::<Vec<_>>();
    let mut rows = stmt.query([])?;
    let mut items = vec![];
    while let Some(row) = rows.next()? {
        let mut item = vec![];
        for i in 0..cols.len() {
            item.push(match row.get_ref(i)? {
                ValueRef::Text(t) => json!(String::from_utf8_lossy(t)
                    .chars()
                    .take(100)
                    .collect::<String>()),
                ValueRef::Integer(n) => json!(n),
                ValueRef::Real(n) => json!(n),
                _ => V::Null,
            });
        }
        items.push(item);
        if serde_json::to_vec(&items)?.len() > 4000 {
            items.pop();
            break;
        }
    }
    Ok(json!({"columns":cols,"items":items}))
}
