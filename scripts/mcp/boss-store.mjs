import { cachedImages } from "./boss-images.mjs";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { evaluate, search } from "./screen.mjs";
import { scanRecommendations } from "./boss-cdp.mjs";

export function bossStore(path, chrome, { scan = scanRecommendations, cooldown = 15000, cachePath } = {}) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=3000;
 PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS boss_jobs(id TEXT PRIMARY KEY,record TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS boss_tasks(id TEXT PRIMARY KEY,pid INTEGER,status TEXT,created INTEGER,reason TEXT,intent TEXT,finished INTEGER);
 CREATE UNIQUE INDEX IF NOT EXISTS boss_active ON boss_tasks((1)) WHERE status IN ('queued','running','cancelling');
 CREATE TABLE IF NOT EXISTS boss_windows(task TEXT,seq INTEGER,observed INTEGER,missing INTEGER,added INTEGER,updated INTEGER,unchanged INTEGER,PRIMARY KEY(task,seq));
 CREATE TABLE IF NOT EXISTS boss_seen(task TEXT,id TEXT,PRIMARY KEY(task,id));`);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const write = (sql, ...args) => db.prepare(sql).run(...args);
  function atomic(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      db.exec("COMMIT");
      return value;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function active() {
    const t = one("SELECT * FROM boss_tasks WHERE status IN ('queued','running','cancelling')");
    if (!t) return;
    try {
      if (t.pid > 0) {
        process.kill(t.pid, 0);
        return t;
      }
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
    finish(t.id, "interrupted");
  }
  function status(id) {
    atomic(active);
    const task = id
      ? one("SELECT id,status,reason,intent,created,finished FROM boss_tasks WHERE id=?", id)
      : one("SELECT id,status,reason,intent,created,finished FROM boss_tasks ORDER BY rowid DESC LIMIT 1");
    if (!task) {
      if (id) throw Error("未找到采集任务");
      return { status: "idle" };
    }
    const windows = db
      .prepare(
        "SELECT seq,observed,missing,added,updated,unchanged FROM boss_windows WHERE task=? ORDER BY seq",
      )
      .all(task.id);
    const unique = one("SELECT count(*) AS n FROM boss_seen WHERE task=?", task.id).n;
    return { ...task, unique, windows };
  }
  function finish(id, reason) {
    const any = one("SELECT 1 FROM boss_seen WHERE task=?", id);
    const cancelled = one("SELECT status FROM boss_tasks WHERE id=?", id).status === "cancelling";
    if (cancelled) reason = "cancelled";
    const state =
      reason === "end"
        ? "completed"
        : reason === "cancelled"
          ? "cancelled"
          : [
                "login",
                "verification",
                "restricted",
                "navigation",
                "intent_missing",
                "intent_changed",
              ].includes(reason)
            ? "blocked"
            : any
              ? "partial"
              : "failed";
    write("UPDATE boss_tasks SET status=?,reason=?,finished=? WHERE id=?", state, reason, Date.now(), id);
  }
  let controller,
    running = Promise.resolve();
  function start(options) {
    const id = randomUUID();
    const current = atomic(() => {
      const other = active();
      if (other) return other.id;
      const last = one("SELECT finished FROM boss_tasks ORDER BY rowid DESC LIMIT 1");
      if (last && Date.now() - last.finished < cooldown) throw Error("请在上次任务结束 15 秒后再采集");
      write(
        "INSERT INTO boss_tasks VALUES(?,?,'queued',?,NULL,?,NULL)",
        id,
        process.pid,
        Date.now(),
        options.intent ?? null,
      );
      return id;
    });
    if (current !== id) return status(current);
    controller = new AbortController();
    running = new Promise((resolve) => setImmediate(resolve)).then(() => execute(id, options, controller));
    return status(id);
  }
  async function execute(id, options, ctrl) {
    let seq = 0;
    const check = () => {
      if (one("SELECT status FROM boss_tasks WHERE id=?", id).status === "cancelling") ctrl.abort();
    };
    const timer = setInterval(() => {
      try {
        check();
      } catch {
        ctrl.abort("storage_error");
      }
    }, 250);
    const timeout = setTimeout(() => ctrl.abort("timeout"), 600000);
    let reason = "browser_error";
    try {
      if (!write("UPDATE boss_tasks SET status='running' WHERE id=? AND status='queued'", id).changes) return;
      ctrl.signal.throwIfAborted();
      const page = await chrome.page();
      ctrl.signal.throwIfAborted();
      reason = await scan(page, {
        ...options,
        signal: ctrl.signal,
        commit: (batch) =>
          atomic(() => {
            check();
            ctrl.signal.throwIfAborted();
            let added = 0,
              updated = 0,
              unchanged = 0;
            for (const job of batch.jobs) {
              const prev = one("SELECT record FROM boss_jobs WHERE id=?", job.id)?.record;
              const old = prev && JSON.parse(prev);
              const row = { ...job };
              if (old?.contacted) row.contacted = true;
              if (old && old.title === job.title && old.company === job.company && !row.jd) row.jd = old.jd;
              const record = JSON.stringify(row);
              if (prev === record) unchanged++;
              else {
                write(
                  "INSERT INTO boss_jobs VALUES(?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record",
                  job.id,
                  record,
                );
                if (prev) updated++;
                else added++;
              }
              write("INSERT OR IGNORE INTO boss_seen VALUES(?,?)", id, job.id);
            }
            write("UPDATE boss_tasks SET intent=? WHERE id=?", batch.intent, id);
            write(
              "INSERT INTO boss_windows VALUES(?,?,?,?,?,?,?)",
              id,
              ++seq,
              batch.observed,
              batch.missing,
              added,
              updated,
              unchanged,
            );
          }),
      });
    } catch (error) {
      if (String(error?.code).startsWith("ERR_SQLITE")) reason = "storage_error";
      if (ctrl.signal.aborted)
        reason = typeof ctrl.signal.reason === "string" ? ctrl.signal.reason : "cancelled";
    } finally {
      clearTimeout(timeout);
      clearInterval(timer);
      atomic(() => finish(id, reason));
    }
  }
  function cancel(id) {
    const t = atomic(() => {
      const row = active();
      if (row?.id !== id) throw Error("任务没有运行");
      write("UPDATE boss_tasks SET status='cancelling' WHERE id=?", id);
      return row;
    });
    if (t.pid === process.pid) controller?.abort();
    return status(id);
  }
  function query(rules, filters, ids, includeImages = false) {
    const rows = (
      ids
        ? db
            .prepare(
              "SELECT record FROM boss_jobs WHERE id IN (" + ids.map(() => "?").join(",") + ") ORDER BY id",
            )
            .all(...ids)
        : db.prepare("SELECT record FROM boss_jobs ORDER BY id").all()
    )
      .map((r) => JSON.parse(r.record))
      .map((j) => {
        const row = evaluate(j, rules);
        const { eligible, logoKey, avatarKey, ...result } = row;
        if (includeImages && ids) result.images = cachedImages(cachePath, j);
        return { ...result, shortlist: eligible, reasons: row.reasons.filter((r) => r.label !== "投递资格") };
      })
      .sort((a, b) => b.preference.length - a.preference.length);
    if (ids) return { items: rows };
    const { shortlist, ...rest } = filters;
    return search(
      rows.filter((j) => shortlist == null || shortlist === j.shortlist),
      rest,
    );
  }
  return {
    start,
    status,
    cancel,
    query,
    finished: () => running,
    async close() {
      controller?.abort();
      await chrome.close();
      await running;
      await chrome.close();
      db.close();
    },
  };
}
