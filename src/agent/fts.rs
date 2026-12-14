use super::*;
use jieba_rs::Jieba;
use std::sync::LazyLock;

// Bump this when changing the dictionary, token normalization or indexed fields.
const VERSION: &str = "jieba-0.12.0-v1";
static DICT: LazyLock<Jieba> = LazyLock::new(|| {
    let mut j = Jieba::new();
    for word in ["后端", "前端", "算法", "全栈", "运维", "大模型", "推荐系统"] {
        j.add_word(word, Some(100000), None);
    }
    j
});

fn tokens(text: &str) -> Vec<String> {
    // Keep symbols in technical names meaningful before unicode61 splits punctuation.
    let normalized = text
        .chars()
        .map(|c| match c {
            '！'..='～' => char::from_u32(c as u32 - 0xfee0).unwrap(),
            _ => c,
        })
        .collect::<String>()
        .to_lowercase()
        .replace("c++", " cpp ")
        .replace("c#", " csharp ")
        .replace(".net", " dotnet ")
        .replace("node.js", " nodejs ");
    let mut out = vec![];
    for word in normalized
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
    {
        let mut rest = word;
        while !rest.is_empty() {
            let ascii = rest.as_bytes()[0].is_ascii();
            let end = rest
                .find(|c: char| c.is_ascii() != ascii)
                .unwrap_or(rest.len());
            let part = &rest[..end];
            if ascii {
                out.push(part.to_owned())
            } else {
                out.extend(
                    DICT.cut_for_search(part, false)
                        .iter()
                        .map(|t| t.word.to_owned()),
                )
            }
            rest = &rest[end..];
        }
    }
    out
}

pub(super) fn expression(query: &str) -> Result<String> {
    if query.chars().count() > 200 {
        return Err("全文查询最多 200 字，请精简关键词".into());
    }
    let unique = tokens(query)
        .into_iter()
        .collect::<std::collections::BTreeSet<_>>();
    if unique.is_empty() {
        return Err("全文查询请包含文字、技术名或数字".into());
    }
    // Every term is quoted as a literal; operators and column selectors are never interpolated.
    Ok(unique
        .iter()
        .map(|t| format!("\"{}\"", t.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" OR "))
}

pub(crate) fn upgrade(tx: &rusqlite::Transaction<'_>) -> Result<()> {
    let version: Option<String> = tx
        .query_row("SELECT version FROM jobs_fts_version WHERE id=1", [], |r| {
            r.get(0)
        })
        .optional()?;
    if version.as_deref() != Some(VERSION) {
        tx.execute("DELETE FROM jobs_fts", [])?;
        tx.execute(
            "INSERT OR IGNORE INTO jobs_fts_dirty SELECT id FROM jobs",
            [],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO jobs_fts_version VALUES(1,?)",
            [VERSION],
        )?;
    }
    flush(tx)
}

pub(crate) fn flush(tx: &rusqlite::Transaction<'_>) -> Result<()> {
    let mut rows = tx.prepare(
        "SELECT j.id,j.title,
        (SELECT group_concat(tag,' ') FROM (
            SELECT tag COLLATE NOCASE AS tag FROM job_tags WHERE job_id=j.id
            UNION SELECT value FROM json_each(s.tags)
            UNION SELECT value FROM json_each(e.tech_tags)
        )),j.company,j.description
        FROM jobs_fts_dirty d JOIN jobs j ON j.id=d.job_id
        LEFT JOIN job_state s ON s.job_id=j.id LEFT JOIN job_enrichment e ON e.job_id=j.id",
    )?;
    let mut insert = tx.prepare(
        "INSERT OR REPLACE INTO jobs_fts(rowid,title,tags,company,description) VALUES(?,?,?,?,?)",
    )?;
    let mut pending = rows.query([])?;
    while let Some(row) = pending.next()? {
        let column = |i: usize| -> rusqlite::Result<String> {
            Ok(tokens(row.get::<_, Option<String>>(i)?.as_deref().unwrap_or("")).join(" "))
        };
        insert.execute(params![
            row.get::<_, i64>(0)?,
            column(1)?,
            column(2)?,
            column(3)?,
            column(4)?
        ])?;
    }
    tx.execute("DELETE FROM jobs_fts_dirty", [])?;
    Ok(())
}
