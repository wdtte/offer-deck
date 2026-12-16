import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { collect, chatWindow } from "./sandbox.mjs";
import { defaults, evaluate, suggest } from "./screen.mjs";

const stringify = JSON.stringify;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const day = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
export function workflow(path, { pace = 600, openChat = chatWindow, collector = collect } = {}) {
  const db = new DatabaseSync(path);
  db.exec(`
 PRAGMA busy_timeout=3000;
 PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS demo_runs(id TEXT PRIMARY KEY, created INTEGER, scan TEXT, rules TEXT, source TEXT, windows TEXT);
 CREATE TABLE IF NOT EXISTS demo_sources(run TEXT PRIMARY KEY REFERENCES demo_runs, source TEXT);
 INSERT OR IGNORE INTO demo_sources SELECT id,id FROM demo_runs;
 CREATE INDEX IF NOT EXISTS demo_by_session ON demo_sources(source);
 CREATE TABLE IF NOT EXISTS demo_discarded(session TEXT PRIMARY KEY, at INTEGER);
 CREATE TABLE IF NOT EXISTS demo_library(id TEXT PRIMARY KEY, snapshot TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS demo_collections(id TEXT PRIMARY KEY, pid INTEGER, created INTEGER, status TEXT, windows INTEGER DEFAULT 0, seen INTEGER DEFAULT 0, duplicates INTEGER DEFAULT 0, detail TEXT, error TEXT);
 CREATE UNIQUE INDEX IF NOT EXISTS one_collection ON demo_collections((1)) WHERE status IN ('queued','running');
 CREATE TABLE IF NOT EXISTS demo_owners(run TEXT PRIMARY KEY REFERENCES demo_runs, pid INTEGER);
 CREATE TABLE IF NOT EXISTS demo_jobs(run TEXT REFERENCES demo_runs, id TEXT, snapshot TEXT, verdict TEXT, reasons TEXT, analysis TEXT, PRIMARY KEY(run,id));
 CREATE TABLE IF NOT EXISTS demo_batches(run TEXT PRIMARY KEY REFERENCES demo_runs, day TEXT, status TEXT, next_at INTEGER);
 CREATE UNIQUE INDEX IF NOT EXISTS one_demo_runner ON demo_batches((1)) WHERE status IN ('running','paused');
 CREATE TABLE IF NOT EXISTS demo_items(run TEXT REFERENCES demo_batches, id TEXT, payload TEXT, status TEXT, stage TEXT, PRIMARY KEY(run,id));
 CREATE TABLE IF NOT EXISTS demo_events(seq INTEGER PRIMARY KEY, run TEXT REFERENCES demo_batches, at INTEGER, job TEXT, message TEXT);
 CREATE TABLE IF NOT EXISTS demo_receipts(run TEXT, id TEXT, step TEXT, at INTEGER, PRIMARY KEY(run,id,step), FOREIGN KEY(run,id) REFERENCES demo_items);
 `);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const many = (sql, ...args) => db.prepare(sql).all(...args);
  const write = (sql, ...args) => db.prepare(sql).run(...args);
  const event = (run, id, msg) =>
    write("INSERT INTO demo_events(run,at,job,message) VALUES(?,?,?,?)", run, Date.now(), id, msg);
  function atomic(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function recoverCollection() {
    const active = one("SELECT id,pid FROM demo_collections WHERE status IN ('queued','running')");
    if (!active) return;
    try {
      if (active.pid > 0) {
        process.kill(active.pid, 0);
        return active.id;
      }
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
    write(
      "UPDATE demo_collections SET status='failed',error='采集进程已退出，请重新采集' WHERE id=?",
      active.id,
    );
  }
  // A second stdio client may connect to the same sandbox. Only settle a
  // stranded batch if its executor is gone. Never replay a possibly sent step.
  atomic(() => {
    recoverCollection();
    // Upgrade the sandbox in place. Old revisions retain their original snapshots.
    if (!one("SELECT 1 FROM demo_library LIMIT 1") && !one("SELECT 1 FROM demo_collections LIMIT 1")) {
      write("INSERT OR IGNORE INTO demo_library SELECT id,snapshot FROM demo_jobs ORDER BY rowid DESC");
    }
    for (const row of many(
      "SELECT b.run,o.pid FROM demo_batches b LEFT JOIN demo_owners o USING(run) WHERE status IN ('running','paused','stopping')",
    )) {
      if (row.pid > 0) {
        try {
          process.kill(row.pid, 0);
          continue;
        } catch (e) {
          if (e.code !== "ESRCH") throw e;
        }
      }
      write(
        "UPDATE demo_items SET status='review',stage='进程中断，待核实' WHERE run=? AND status='running'",
        row.run,
      );
      write(
        "UPDATE demo_items SET status='cancelled',stage='未执行' WHERE run=? AND status='queued'",
        row.run,
      );
      write("UPDATE demo_batches SET status='failed',next_at=0 WHERE run=?", row.run);
      event(row.run, "", "执行器已退出，未重放操作");
    }
  });
  const sourceOf = (run) => one("SELECT source FROM demo_sources WHERE run=?", run).source;
  function raw(id) {
    const row = one("SELECT * FROM demo_runs WHERE id=?", id);
    if (!row) throw Error("找不到模拟批次");
    return row;
  }

  function navigation() {
    return {
      sessions: many(`SELECT s.source AS id,r.created,
       (SELECT count(*) FROM demo_sources v WHERE v.source=s.source) AS version,
       (SELECT count(*) FROM demo_jobs j WHERE j.run=s.run AND j.analysis!='null') AS count
       FROM demo_sources s JOIN demo_runs r ON r.id=s.run
       WHERE s.rowid IN (SELECT max(rowid) FROM demo_sources GROUP BY source)
       AND s.source NOT IN (SELECT session FROM demo_discarded) ORDER BY s.rowid DESC`),
      history: many(
        "SELECT run AS id,b.status,count(*) AS count FROM demo_batches b JOIN demo_items USING(run) GROUP BY run ORDER BY b.rowid DESC",
      ),
    };
  }
  const latest = (session) =>
    one("SELECT run FROM demo_sources WHERE source=? ORDER BY rowid DESC LIMIT 1", session).run;
  function editable(run) {
    const session = sourceOf(run);
    if (latest(session) !== run) throw Error("候选或规则已有新版本，请刷新候选后重新核对");
    if (one("SELECT 1 FROM demo_discarded WHERE session=?", session))
      throw Error("这批候选已舍弃，请重新提案");
    if (one("SELECT 1 FROM demo_batches WHERE run=?", run)) throw Error("本批已授权，不能修改");
    return session;
  }
  function discard(run) {
    raw(run);
    atomic(() => write("INSERT INTO demo_discarded VALUES(?,?)", editable(run), Date.now()));
    return read(run);
  }
  function show(page, run) {
    if (page === "jobs") return library();
    if (!run) {
      const nav = navigation();
      run = (page === "log" ? nav.history : nav.sessions)[0]?.id;
      if (!run) return { ...nav, page, id: "", rows: [] };
    }
    raw(run);
    if (page === "candidates") return read(latest(sourceOf(run)));
    const snapshot = read(run);
    if (!snapshot.task) throw Error("此批候选尚未授权");
    return { ...snapshot, page };
  }
  function read(run) {
    const r = raw(run);
    const rows = many("SELECT * FROM demo_jobs WHERE run=? ORDER BY rowid", run).map((j) => ({
      ...JSON.parse(j.snapshot),
      verdict: j.verdict,
      reasons: JSON.parse(j.reasons),
      analysis: JSON.parse(j.analysis),
    }));
    const task = one("SELECT status,next_at AS nextAt FROM demo_batches WHERE run=?", run);
    if (task) {
      task.items = many("SELECT * FROM demo_items WHERE run=? ORDER BY rowid", run).map((i) => ({
        ...JSON.parse(i.payload),
        status: i.status,
        stage: i.stage,
      }));
      task.events = many("SELECT seq,at,job,message FROM demo_events WHERE run=? ORDER BY seq DESC", run);
    }
    const session = sourceOf(run);
    const discarded = !!one("SELECT 1 FROM demo_discarded WHERE session=?", session);
    return {
      ...navigation(),
      page: "candidates",
      session,
      discarded,
      version: one(
        "SELECT count(*) AS n FROM demo_sources WHERE source=? AND rowid <= (SELECT rowid FROM demo_sources WHERE run=?)",
        session,
        run,
      ).n,
      id: run,
      scan: JSON.parse(r.scan),
      rules: JSON.parse(r.rules),
      source: r.source,
      rows,
      task,
    };
  }
  function save({ scan, windows, jobs }, rules, analyses, previous) {
    const id = randomUUID();
    const ordered = jobs
      .map((j) => evaluate(j, rules))
      .sort((a, b) => b.preference.length - a.preference.length);
    if (analyses) {
      const rank = (j) => analyses.findIndex((a) => a.id === j.id);
      if (
        !analyses.every((a) =>
          ordered.some((j) => j.id === a.id && j.eligible && j.jd.includes(a.evidence)),
        ) ||
        new Set(analyses.map((a) => a.id)).size !== analyses.length
      )
        throw Error("候选重复、不符合规则或 JD 引文无法核实");
      ordered.sort((a, b) => (rank(a) < 0 ? Infinity : rank(a)) - (rank(b) < 0 ? Infinity : rank(b)));
    }
    atomic(() => {
      const source = previous ? editable(previous) : id;
      write(
        "INSERT INTO demo_runs VALUES(?,?,?,?,?,?)",
        id,
        Date.now(),
        stringify(scan),
        stringify(rules),
        analyses ? "Agent 分析" : "示例分析",
        stringify(windows),
      );
      write("INSERT INTO demo_sources VALUES(?,?)", id, source);
      for (const { verdict, reasons, ...j } of ordered) {
        const analysis = analyses ? analyses.find((a) => a.id === j.id) : j.eligible ? suggest(j) : null;
        write(
          "INSERT INTO demo_jobs VALUES(?,?,?,?,?,?)",
          id,
          j.id,
          stringify(j),
          verdict,
          stringify(reasons),
          stringify(analysis ?? null),
        );
      }
    });
    return read(id);
  }

  function collection(id) {
    const fields = "SELECT id,created,status,windows,seen,duplicates,error FROM demo_collections ";
    const c = id ? one(fields + "WHERE id=?", id) : one(fields + "ORDER BY rowid DESC LIMIT 1");
    if (id && !c) throw Error("找不到采集任务");
    if (c && ["queued", "running"].includes(c.status) && !atomic(recoverCollection)) return collection(c.id);
    return c;
  }
  function contacts() {
    return new Set(many("SELECT DISTINCT id FROM demo_receipts WHERE step='chat'").map((j) => j.id));
  }
  function library(collectionId) {
    const last = one("SELECT rules FROM demo_runs ORDER BY rowid DESC LIMIT 1");
    const rules = last ? JSON.parse(last.rules) : defaults;
    const contacted = contacts();
    const c = collection(collectionId);
    const rows = many("SELECT snapshot FROM demo_library ORDER BY id")
      .map((row) => {
        const j = JSON.parse(row.snapshot);
        return evaluate({ ...j, contacted: j.contacted || contacted.has(j.id) }, rules);
      })
      .sort((a, b) => b.preference.length - a.preference.length);
    return { page: "jobs", id: "", collection: c, rows, rules, ...navigation() };
  }
  async function runCollection(id) {
    try {
      write("UPDATE demo_collections SET status='running' WHERE id=?", id);
      const { scan, windows, jobs } = await collector((p) =>
        write(
          "UPDATE demo_collections SET windows=?,seen=?,duplicates=? WHERE id=?",
          p.windows,
          p.seen,
          p.duplicates,
          id,
        ),
      );
      atomic(() => {
        for (const j of jobs) write("INSERT OR REPLACE INTO demo_library VALUES(?,?)", j.id, stringify(j));
        write(
          "UPDATE demo_collections SET status=?,windows=?,seen=?,duplicates=?,detail=? WHERE id=?",
          scan.complete ? "completed" : "partial",
          scan.windows,
          scan.seen,
          scan.duplicates,
          stringify(windows),
          id,
        );
      });
    } catch {
      write(
        "UPDATE demo_collections SET status='failed',error='采集失败，已保留原岗位库。请检查本机 Chrome 后重试。' WHERE id=?",
        id,
      );
    }
  }
  let collecting = Promise.resolve();
  function startCollection() {
    const id = randomUUID();
    const current = atomic(() => {
      const active = recoverCollection();
      if (active) return active;
      write(
        "INSERT INTO demo_collections(id,pid,created,status) VALUES(?,?,?,'queued')",
        id,
        process.pid,
        Date.now(),
      );
      return id;
    });
    if (current === id)
      collecting = new Promise((resolve) => setImmediate(resolve)).then(() => runCollection(id));
    return library(current);
  }
  function revise(run, rules, analyses) {
    if (run) {
      const r = raw(run);
      const contacted = contacts();
      const jobs = many("SELECT snapshot FROM demo_jobs WHERE run=? ORDER BY rowid", run).map((row) => {
        const j = JSON.parse(row.snapshot);
        return { ...j, contacted: j.contacted || contacted.has(j.id) };
      });
      return save(
        { jobs, scan: JSON.parse(r.scan), windows: JSON.parse(r.windows) },
        rules || JSON.parse(r.rules),
        analyses,
        run,
      );
    }
    const current = library();
    if (!current.rows.length) throw Error("岗位库为空，请先采集");
    const c = one(
      "SELECT * FROM demo_collections WHERE status IN ('completed','partial') ORDER BY rowid DESC LIMIT 1",
    );
    const legacy = !c && one("SELECT scan,windows FROM demo_runs ORDER BY rowid DESC LIMIT 1");
    const scan = c
      ? { seen: c.seen, duplicates: c.duplicates, windows: c.windows, complete: c.status === "completed" }
      : JSON.parse(legacy.scan);
    return save(
      { jobs: current.rows, scan, windows: JSON.parse(c?.detail || legacy.windows) },
      rules || current.rules,
      analyses,
    );
  }
  function stage(run, id, status, message, receipt) {
    atomic(() => {
      if (receipt) write("INSERT INTO demo_receipts VALUES(?,?,?,?)", run, id, receipt, Date.now());
      write("UPDATE demo_items SET status=?,stage=? WHERE run=? AND id=?", status, message, run, id);
      event(run, id, message);
    });
  }
  function control(run, action) {
    atomic(() => {
      const b = one("SELECT status FROM demo_batches WHERE run=?", run);
      if (
        !b ||
        !{ pause: ["running"], resume: ["paused"], stop: ["running", "paused"] }[action]?.includes(b.status)
      )
        throw Error("任务状态已变化");
      write(
        "UPDATE demo_batches SET status=?,next_at=0 WHERE run=?",
        { pause: "paused", resume: "running", stop: "stopping" }[action],
        run,
      );
      event(run, "", { pause: "暂停领取下一岗", resume: "继续执行", stop: "停止后续岗位" }[action]);
    });
    return read(run);
  }
  async function execute(run, rows, items) {
    let chat,
      active = "",
      triggered = false;
    const bosses = new Set(),
      companies = new Map();
    const prior = many(
      `SELECT i.id,b.day,j.snapshot FROM demo_items i
   JOIN demo_batches b USING(run)
   JOIN demo_jobs j ON j.run=i.run AND j.id=i.id
   WHERE i.run!=? AND i.status IN ('success','review')`,
      run,
    );
    const seen = new Set(prior.map((i) => i.id));
    for (const p of prior) {
      const job = JSON.parse(p.snapshot);
      if (Date.parse(day()) - Date.parse(p.day) < 30 * 86400000) bosses.add(job.boss);
      if (p.day === day()) companies.set(job.company, (companies.get(job.company) || 0) + 1);
    }
    let final = "completed";
    try {
      chat = await openChat();
      for (const item of items) {
        const { id, greeting, attach } = item;
        const j = rows.find((r) => r.id === id);
        for (;;) {
          const b = one("SELECT * FROM demo_batches WHERE run=?", run);
          if (b.status === "stopping" || b.day !== day()) {
            final = "stopped";
            break;
          }
          if (b.status === "running" && b.next_at <= Date.now()) break;
          await delay(100);
        }
        if (final === "stopped") break;
        active = id;
        triggered = false;
        write("UPDATE demo_batches SET next_at=0 WHERE run=?", run);
        const step = (message, receipt) => stage(run, id, "running", message, receipt);
        step("定位岗位，核实招聘者");
        const reason = seen.has(id)
          ? "已有投递或待核实记录"
          : bosses.has(j.boss)
            ? "该招聘者在 30 天冷却期内"
            : (companies.get(j.company) || 0) >= 3
              ? "当日公司额度已满"
              : await chat.locate(j);
        if (reason) {
          stage(run, id, "skipped", reason);
          active = "";
          continue;
        }
        await delay(pace);
        if (
          one("SELECT status FROM demo_batches WHERE run=?", run).status === "stopping" ||
          day() !== one("SELECT day FROM demo_batches WHERE run=?", run).day
        ) {
          stage(run, id, "cancelled", "已停止，未发起沟通");
          active = "";
          final = "stopped";
          break;
        }
        triggered = true;
        if (!(await chat.open())) throw Error("未能核实会话");
        bosses.add(j.boss);
        companies.set(j.company, (companies.get(j.company) || 0) + 1);
        step("已建立模拟会话，准备发送招呼", "chat");
        await delay(pace);
        if (!(await chat.text(greeting))) {
          stage(run, id, "review", "文字回执不明，未重发或补发附件");
          active = "";
          continue;
        }
        step("已确认文字回执", "text");
        if (attach) {
          await delay(pace);
          if (!(await chat.attach("示例简历 · 后端.pdf"))) throw Error("附件回执不明");
          step("已确认模拟简历附件", "attachment");
        }
        stage(run, id, "success", "模拟投递完成", "done");
        active = "";
        if (item !== items.at(-1)) {
          write("UPDATE demo_batches SET next_at=? WHERE run=?", Date.now() + pace * 4, run);
          event(run, id, "等待下一岗位");
        }
      }
    } catch {
      final = "failed";
      if (active)
        stage(run, active, triggered ? "review" : "failed", triggered ? "操作中断，结果待核实" : "核验失败");
    } finally {
      await chat?.close().catch(() => {});
      atomic(() => {
        write(
          "UPDATE demo_items SET status='cancelled', stage='未执行' WHERE run=? AND status='queued'",
          run,
        );
        write("UPDATE demo_batches SET status=?,next_at=0 WHERE run=?", final, run);
        event(
          run,
          "",
          final === "completed" ? "批次结束" : final === "failed" ? "模拟窗口异常，已终止" : "已停止后续岗位",
        );
      });
    }
  }
  let running = Promise.resolve();
  function authorize(run, items) {
    const snap = read(run);
    if (snap.task) {
      if (stringify(snap.task.items.map(({ stage, status, ...i }) => i)) === stringify(items)) return snap;
      throw Error("本批已授权，不能修改");
    }
    if (
      !items.length ||
      new Set(items.map((i) => i.id)).size !== items.length ||
      items.some(
        (i) => !snap.rows.some((j) => j.id === i.id && j.eligible && j.analysis) || !i.greeting.trim(),
      )
    )
      throw Error("请核对勾选项和招呼");
    atomic(() => {
      if (one("SELECT run FROM demo_batches WHERE status IN ('running','paused','stopping')"))
        throw Error("已有批次运行中，请先查看执行记录");
      editable(run);
      write("INSERT INTO demo_owners VALUES(?,?)", run, process.pid);
      write("INSERT INTO demo_batches VALUES(?,?,'running',0)", run, day());
      for (const item of items)
        write("INSERT INTO demo_items VALUES(?,?,?,'queued','已授权')", run, item.id, stringify(item));
      event(run, "", "已确认 " + items.length + " 个模拟岗位，准备浏览器");
    });
    running = execute(run, snap.rows, items);
    return read(run);
  }
  return {
    startCollection,
    collection,
    collected: () => collecting,
    library,
    show,
    discard,
    read,
    revise,
    control,
    authorize,
    finished: () => running,
    close: () => db.close(),
  };
}
