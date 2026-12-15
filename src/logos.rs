use crate::{Connection, ResultV, V};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{collections::HashMap, io::Read, time::Duration};
use url::Url;

pub(super) fn source(raw: &str) -> Option<Url> {
    if raw.is_empty() || raw.len() > 2048 {
        return None;
    }
    let mut url = Url::parse("https://img.bosszhipin.com/")
        .ok()?
        .join(raw)
        .ok()?;
    let host = url.host_str()?;
    if !matches!(url.scheme(), "https" | "http")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !(host == "img.bosszhipin.com"
            || host == "img.zhipin.com"
            || host.ends_with(".bczcdn.com")
            || host == "img2.bosszhipin.com"
            || host == "img1.bosszhipin.com")
    {
        return None;
    }
    url.set_scheme("https").ok()?;
    Some(url)
}

pub fn register(db: &Connection, company: &str, raw: &str) -> rusqlite::Result<()> {
    if !company.is_empty() {
        if let Some(url) = source(raw) {
            db.execute(
                "INSERT OR REPLACE INTO company_logos(company,source)
                SELECT ?1,?2 WHERE NOT EXISTS (
                  SELECT 1 FROM company_logos WHERE company=?1 AND source=?2)",
                [company, url.as_str()],
            )?;
        }
    }
    Ok(())
}

pub fn attach(db: &Connection, rows: &mut [V]) -> rusqlite::Result<()> {
    let mut q = db.prepare("SELECT company,id FROM company_logos")?;
    let ids = q
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    for row in rows {
        if let Some(id) = row["company"].as_str().and_then(|s| ids.get(s)) {
            row["logo"] = V::from(*id);
        }
    }
    Ok(())
}

fn mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(&[255, 216, 255]) {
        Some("jpeg")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("webp")
    } else {
        None
    }
}

pub fn register_avatar(db: &Connection, key: &str, boss: &str, raw: &str) -> rusqlite::Result<()> {
    if let Some(url) = source(raw) {
        db.execute("INSERT OR REPLACE INTO recruiter_avatars(recruiter_key,source)
          SELECT recruiter_key,?3 FROM jobs WHERE platform='boss' AND job_key=?1 AND recruiter_key=?2
          AND NOT EXISTS(SELECT 1 FROM recruiter_avatars WHERE recruiter_key=?2 AND source=?3)",
          [key,boss,url.as_str()])?;
    }
    Ok(())
}

pub fn read(db: &Connection, id: i64) -> ResultV {
    read_image(db, id, false)
}
pub fn avatar(db: &Connection, id: i64) -> ResultV {
    read_image(db, id, true)
}
fn read_image(db: &Connection, id: i64, portrait: bool) -> ResultV {
    let (raw, cached): (String, Option<Vec<u8>>) = db.query_row(
        if portrait {
            "SELECT source,image FROM recruiter_avatars WHERE id=?"
        } else {
            "SELECT source,image FROM company_logos WHERE id=?"
        },
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut bytes = cached.unwrap_or_default();
    if bytes.is_empty() {
        let url = source(&raw).ok_or("invalid logo host")?;
        let agent = ureq::AgentBuilder::new()
            .redirects(0)
            .timeout(Duration::from_secs(6))
            .build();
        let response = agent.get(url.as_str()).call()?;
        if response.status() != 200 {
            return Ok(V::Null);
        }
        response
            .into_reader()
            .take(524289)
            .read_to_end(&mut bytes)?;
        if bytes.len() > 524288 || mime(&bytes).is_none() {
            return Ok(V::Null);
        }
        db.execute(
            if portrait {
                "UPDATE recruiter_avatars SET image=? WHERE id=? AND source=?"
            } else {
                "UPDATE company_logos SET image=? WHERE id=? AND source=?"
            },
            rusqlite::params![bytes, id, raw],
        )?;
    }
    let kind = mime(&bytes).ok_or("invalid logo")?;
    Ok(V::String(format!(
        "data:image/{kind};base64,{}",
        STANDARD.encode(bytes)
    )))
}

#[test]
fn company_cache() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    for _ in 0..2 {
        register(&db, "Acme", "//img.bosszhipin.com/a.png").unwrap();
    }
    assert_eq!(
        db.execute(
            "UPDATE company_logos SET image=?",
            [include_bytes!("../extension/icons/icon-16.png").as_slice()]
        )
        .unwrap(),
        1
    );
    assert!(read(&db, 1)
        .unwrap()
        .as_str()
        .unwrap()
        .starts_with("data:image/png;"));
    register(&db, "Acme", "https://img.bosszhipin.com/b.png").unwrap();
    assert_eq!(
        db.query_row(
            "SELECT id FROM company_logos WHERE image IS NULL",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        2
    );
    assert!(source("https://img.bosszhipin.com.example.org/logo").is_none());
}

#[test]
fn portraits_are_bound_to_the_recruiter() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    db.execute_batch("INSERT INTO jobs(job_key,url,title,company,recruiter_key) VALUES('j','url','title','A','boss')").unwrap();
    let url = "https://img.bosszhipin.com/a.jpg";
    register_avatar(&db, "j", "wrong", url).unwrap();
    register_avatar(&db, "j", "boss", "https://example.org/a.jpg").unwrap();
    register_avatar(&db, "j", "boss", url).unwrap();
    db.execute(
        "UPDATE recruiter_avatars SET image=? WHERE id=1",
        [include_bytes!("../extension/icons/icon-16.png").as_slice()],
    )
    .unwrap();
    register_avatar(&db, "j", "boss", url).unwrap();
    assert!(avatar(&db, 1)
        .unwrap()
        .as_str()
        .unwrap()
        .starts_with("data:image/png;"));
    register_avatar(&db, "j", "boss", "https://img.bosszhipin.com/b.jpg").unwrap();
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM recruiter_avatars WHERE image IS NULL AND id>1",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert!(avatar(&db, 1).is_err());
}
