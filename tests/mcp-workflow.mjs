import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { workflow } from "../scripts/mcp/workflow.mjs";
import { defaults, evaluate } from "../scripts/mcp/screen.mjs";

const choice = (id) => ({ id, greeting: "合成测试招呼", attach: true });
test("All enabled rules survive an early rejection, unknown and preference are distinct", () => {
  const job = { title: "后端工程师", city: "南京", jd: "驻场服务", min: 15, salary: "15K", days: null };
  const row = evaluate(job, defaults);
  assert.equal(row.verdict, "fail");
  assert.deepEqual(
    row.reasons.filter((r) => r.result === "fail").map((r) => r.label),
    ["城市", "JD", "排除词", "月薪下限", "偏好（仅排序）"],
  );
  assert.equal(row.reasons.find((r) => r.label === "招聘者活跃").result, "unknown");
  const pass = evaluate({ ...job, city: "杭州", jd: "Go 服务", min: 27, days: 1 }, defaults);
  assert.equal(pass.verdict, "pass");
  assert.equal(pass.preference.length, 0);
  assert.equal(evaluate({ ...job, city: "杭州", jd: "", min: 27 }, defaults).verdict, "unknown");
});

test("MCP stdio serves three views, real CDP scan, filters, grounded analysis and scoped one-time confirmation", async (t) => {
  const client = new Client({ name: "workflow-test", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: ["scripts/mcp/server.mjs", "--memory"] }),
  );
  t.after(() => client.close());
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.find((t) => t.name === "authorize_demo")._meta.ui.visibility, ["app"]);
  for (const view of ["jobs", "log", "candidates"]) {
    const [r] = (await client.readResource({ uri: "ui://applyst/" + view + ".html" })).contents;
    assert.match(r.mimeType, /mcp-app/);
    assert.ok(r.text.includes('data-view="' + view + '"'));
  }
  const send = (name, args) => client.callTool({ name, arguments: args });
  async function call(name, args = {}) {
    const result = await send(name, args);
    assert.ok(!result.isError, result.content[0].text.slice(0, 200));
    return result;
  }
  assert.equal((await call("show_jobs")).structuredContent.total, 0);
  assert.equal((await call("show_candidates")).structuredContent.status, "idle");
  assert.equal((await call("show_delivery")).structuredContent.status, "idle");
  const started = (await call("collect_demo")).structuredContent;
  assert.equal(started.status, "queued");
  const id = started.collection.id;
  for (let i = 0; i < 100; i++) {
    const c = (await call("get_collection_status", { id })).structuredContent;
    if (!["queued", "running"].includes(c.status)) {
      assert.equal(c.status, "completed");
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal((await call("show_jobs")).structuredContent.total, 12);
  assert.equal((await call("search_jobs", { filters: { contacted: true } })).structuredContent.total, 1);
  assert.ok((await call("get_jobs", { ids: ["J101"] })).structuredContent.items[0].jd);
  const first = await call("screen_jobs", { rules: defaults });
  const { run, scan, counts } = first.structuredContent;
  assert.deepEqual(scan, { seen: 14, duplicates: 2, windows: 3, complete: true });
  assert.deepEqual(counts, { pass: 7, fail: 4, unknown: 1 });
  const result = await call("search_jobs", {
    run,
    filters: { eligible: true, query: "Go", minSalary: 32, city: "杭州", maxDays: 1 },
  });
  assert.deepEqual(
    result.structuredContent.items.map((r) => r.id),
    ["J101"],
  );
  const job = (await call("get_jobs", { run, ids: ["J101"] })).structuredContent.items[0];
  const analysis = {
    id: job.id,
    why: "优先考虑可观测性方向",
    risk: "轮值情况",
    greeting: "请介绍团队分工",
    evidence: "伪造",
  };
  assert.equal((await send("propose_candidates", { run, items: [analysis] })).isError, true);
  analysis.evidence = job.jd.slice(0, 15);
  const next = await call("propose_candidates", { run, items: [analysis] });
  assert.deepEqual(next.structuredContent.candidates, ["J101"]);
  assert.equal(next._meta.snapshot.rows[0].analysis.why, analysis.why);
  const updated = (await call("show_candidates", { run })).structuredContent;
  assert.equal(updated.run, next.structuredContent.run);
  assert.equal(updated.session, run);
  assert.equal(updated.version, 2);
  assert.ok((await send("discard_candidates", { run })).isError);
  const independent = await call("propose_candidates", { items: [analysis] });
  assert.notEqual(independent.structuredContent.session, run);
  const other = independent.structuredContent.run;
  assert.equal((await call("discard_candidates", { run: other })).structuredContent.status, "discarded");
  assert.ok(
    (await send("authorize_demo", { run: other, ticket: independent._meta.ticket, items: [choice("J101")] }))
      .isError,
  );
  assert.ok((await send("propose_candidates", { run: other, items: [analysis] })).isError);
  const confirm = { run: next.structuredContent.run, ticket: next._meta.ticket, items: [choice("J101")] };
  assert.ok((await send("authorize_demo", { ...confirm, run, ticket: first._meta.ticket })).isError);
  assert.ok((await send("authorize_demo", { ...confirm, items: [choice("J102")] })).isError);
  assert.ok((await send("authorize_demo", { ...confirm, items: [choice("J101"), choice("J101")] })).isError);
  assert.ok((await send("authorize_demo", { ...confirm, ticket: first._meta.ticket })).isError);
  await call("authorize_demo", confirm);
  assert.ok((await send("authorize_demo", confirm)).isError);
  let log;
  for (let i = 0; i < 75; i++) {
    log = (await call("show_delivery", { run: confirm.run }))._meta.snapshot.task;
    if (log.status !== "running") break;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(log.status, "completed");
  assert.deepEqual(
    log.items.map((j) => [j.id, j.status]),
    [["J101", "success"]],
  );
  assert.ok(log.events.some((e) => e.message.includes("附件")));
});

test("SQLite keeps all results, receipts, no sends on uncertainty or identity mismatch, recovery on restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "applyst-workflow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "test.db");
  const w = workflow(path, { pace: 1 });
  w.startCollection();
  await w.collected();
  const first = w.revise(undefined, defaults);
  const again = w.revise(undefined, defaults);
  const stop = w.revise(undefined, defaults);
  const r = w.revise(first.id, { ...defaults, minSalary: 26 });
  const items = ["J101", "J106", "J103", "J111"].map(choice);
  w.authorize(r.id, items);
  w.control(r.id, "pause");
  assert.equal(w.read(r.id).task.status, "paused");
  w.control(r.id, "resume");
  await w.finished();
  const full = w.read(r.id);
  assert.deepEqual(
    full.task.items.map((j) => j.status),
    ["success", "skipped", "review", "skipped"],
  );
  assert.deepEqual(w.authorize(r.id, items).task, full.task);
  assert.throws(() => w.revise(r.id, defaults), /已授权/);
  w.authorize(again.id, [choice("J101")]);
  await w.finished();
  assert.equal(w.read(again.id).task.items[0].status, "skipped");
  assert.equal(w.library().rows.filter((j) => j.contacted).length, 3);
  w.authorize(stop.id, [choice("J102")]);
  w.control(stop.id, "stop");
  await w.finished();
  assert.equal(w.read(stop.id).task.items[0].status, "cancelled");
  w.close();
  const db = new DatabaseSync(path);
  assert.deepEqual(
    db
      .prepare("SELECT id FROM demo_receipts WHERE step='attachment'")
      .all()
      .map((r) => r.id),
    ["J101"],
  );
  assert.deepEqual(
    db
      .prepare("SELECT step FROM demo_receipts WHERE id='J103'")
      .all()
      .map((r) => r.step),
    ["chat"],
  );
  db.prepare("UPDATE demo_owners SET pid=0 WHERE run=?").run(stop.id);
  db.prepare("UPDATE demo_batches SET status='running' WHERE run=?").run(stop.id);
  db.prepare("UPDATE demo_items SET status='running' WHERE run=?").run(stop.id);
  db.close();
  const reopened = workflow(path);
  assert.deepEqual(reopened.read(r.id).task, full.task);
  assert.equal(reopened.read(stop.id).task.items[0].status, "review");
  reopened.close();
});

test("Collection is explicit, shared between clients, recoverable and independent of candidate sessions", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "applyst-collection-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "sandbox.db");
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const job = {
    id: "J101",
    title: "后端开发工程师",
    company: "示例",
    boss: "1",
    city: "杭州",
    jd: "Go 服务。",
    min: 32,
    salary: "32K",
    days: 1,
    contacted: false,
  };
  let calls = 0;
  const collector = async (progress) => {
    calls++;
    progress({ windows: 1, seen: 1, duplicates: 0 });
    started.resolve();
    await gate.promise;
    if (calls === 2) throw Error("模拟读取失败");
    return { jobs: [job], scan: { windows: 1, seen: 1, duplicates: 0, complete: calls === 1 }, windows: [] };
  };
  const w = workflow(path, { collector });
  const peer = workflow(path, { collector });
  assert.equal(w.library().collection, undefined);
  assert.equal(calls, 0);
  const first = w.startCollection().collection;
  assert.equal(first.status, "queued");
  await started.promise;
  assert.equal(peer.startCollection().collection.id, first.id);
  assert.equal(peer.collection(first.id).seen, 1);
  assert.equal(peer.library().rows.length, 0);
  gate.resolve();
  await w.collected();
  assert.equal(calls, 1);
  assert.equal(peer.collection(first.id).status, "completed");
  const a = peer.revise(undefined, defaults);
  const b = peer.revise(a.id, defaults);
  const c = peer.revise(b.id, defaults);
  assert.equal(w.show("candidates", a.id).id, c.id);
  assert.equal(c.version, 3);
  assert.throws(() => w.revise(a.id, defaults), /新版本/);
  assert.throws(() => w.authorize(b.id, [choice("J101")]), /新版本/);
  w.discard(c.id);
  assert.throws(() => w.authorize(c.id, [choice("J101")]), /已舍弃/);
  const retry = peer.revise(undefined, defaults);
  assert.notEqual(retry.session, a.session);
  assert.deepEqual(
    w.library().sessions.map((s) => s.id),
    [retry.session],
  );
  w.startCollection();
  await w.collected();
  assert.equal(peer.library().collection.status, "failed");
  assert.equal(peer.library().rows.length, 1);
  job.title = "更新的后端工程师";
  w.startCollection();
  await w.collected();
  assert.equal(peer.library().collection.status, "partial");
  assert.equal(peer.library().rows.length, 1);
  assert.equal(peer.library().rows[0].title, job.title);
  assert.notEqual(peer.read(retry.id).rows[0].title, job.title);
  peer.close();
  w.close();
  const db = new DatabaseSync(path);
  db.exec("UPDATE demo_collections SET status='running',pid=0 WHERE status='partial'");
  db.close();
  const reopened = workflow(path);
  assert.equal(reopened.library().collection.status, "failed");
  assert.equal(reopened.show("candidates", a.id).discarded, true);
  reopened.close();
});
