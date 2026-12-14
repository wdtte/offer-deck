use super::*;

pub(crate) fn load(db: &Connection) -> ResultV {
    if let Some(data) = db
        .query_row(
            "SELECT document FROM classification_config WHERE id=1",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        return Ok(serde_json::from_str(&data)?);
    }
    // Older named rules only recognized '*'. Escape newly special characters on import.
    let mut old=inbox::records(db.prepare("SELECT json_object('name',name,'include',json(positive),'exclude',json(negative)) FROM classification_rules ORDER BY rowid")?,[])?;
    let rows = old.as_array_mut().unwrap();
    for row in rows.iter_mut() {
        for key in ["include", "exclude"] {
            for pattern in row[key].as_array_mut().ok_or("旧规则格式错误")? {
                let text = pattern.as_str().ok_or("旧模式格式错误")?;
                *pattern = json!(text.replace('[', "[[]").replace('?', "[?]"));
            }
        }
    }
    if rows.len() == 1 {
        return Ok(json!({"rules":{"include":rows[0]["include"],"exclude":rows[0]["exclude"]}}));
    }
    let mut config = json!({"rules":{"include":[],"exclude":[]}});
    if !rows.is_empty() {
        config["legacy"] = old;
    }
    Ok(config)
}

fn validate(pattern: &str) -> Result<()> {
    if pattern.trim().is_empty() || pattern.chars().count() > 80 || pattern.contains('\0') {
        return Err("每个模式须为 1 至 80 个有效字符".into());
    }
    let mut chars = pattern.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '[' {
            continue;
        }
        if chars.peek() == Some(&'^') {
            chars.next();
        }
        // SQLite permits ']' as the first literal member of a set.
        chars.next();
        if !chars.any(|ch| ch == ']') {
            return Err("未闭合的字符集合，请使用 [0-9] 或 [[]".into());
        }
    }
    Ok(())
}
pub(crate) fn save(db: &Connection, p: &V) -> ResultV {
    if p.as_object().map(|v| v.len()) != Some(1)
        || p["rules"].as_object().map(|v| v.len()) != Some(2)
    {
        return Err("请在 rules 中填写 include 和 exclude 数组".into());
    }
    for key in ["include", "exclude"] {
        let patterns = p["rules"][key]
            .as_array()
            .filter(|a| a.len() <= 30)
            .ok_or("匹配与排除各限 30 个模式")?;
        for pattern in patterns {
            validate(pattern.as_str().ok_or("每个模式必须是字符串")?)?;
        }
    }
    db.execute(
        "INSERT OR REPLACE INTO classification_config(id,document) VALUES(1,?)",
        [p.to_string()],
    )?;
    Ok(V::Null)
}
pub(super) fn patterns(db: &Connection) -> ResultV {
    let mut doc = load(db)?;
    if doc.get("legacy").is_some() {
        return Err("检测到多套旧规则，请在助手设置的标题分类中选择并保存一套".into());
    }
    Ok(doc["rules"].take())
}
