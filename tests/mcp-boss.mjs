import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { scanRecommendations } from "../scripts/mcp/boss-cdp.mjs";
import { bossStore } from "../scripts/mcp/boss-store.mjs";

const site = "https://fixture.invalid";
async function fixture(mode) {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ serviceWorkers: "block" });
  const calls = [];
  await page.context().route("**/*", async (route) => {
    const { origin, pathname } = new URL(route.request().url());
    calls.push([route.request().method(), origin, pathname]);
    if (origin !== site || route.request().method() !== "GET") return route.abort();
    if (pathname === "/web/geek/job") {
      if (mode === "verify")
        return route.fulfill({ contentType: "text/html; charset=utf-8", body: "<title>安全验证</title>" });
      if (mode === "login")
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: "<div class=login-dialog>扫码登录</div>",
        });
      if (mode === "blocked") return route.fulfill({ status: 429, body: "slow down" });
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          `<!doctype html>
     <nav><a>推荐</a><a class=active>研发（杭州）</a></nav>
     <main style="height:100px;overflow:auto"></main>
     <script>
       const pane=document.querySelector("main");
       const mode=` +
          JSON.stringify(mode) +
          `;
       let loaded=false;
       async function load(n){
         const {zpData}=await fetch("/wapi/zpgeek/job/list.json?page="+n).then(r=>r.json());
         if(mode==="switch"&&n===2)document.querySelector(".active").textContent="设计（上海）";
         const html=zpData.jobList.filter(j=>j.encryptJobId!=="stray").map(j=>
           '<div style="height:150px" class="job-card-wrapper"><div class="job-card-box">'+
           '<a href="/job_detail/'+j.encryptJobId+'.html?securityId=SECRET"><span class="job-name">'+
           (mode==="mismatch"?"异名":j.jobName)+'</span></a>'+
           '<button class="btn-startchat" onclick="fetch(\\'/chat\\')">立即沟通</button></div></div>').join("");
         pane.innerHTML=html+(mode==="missing"?'<div class="job-card-box">缺失编号</div>':"");
         if(mode==="conflict"){
           const card=pane.querySelector(".job-card-wrapper");
           card.dataset.encryptBossId="someone-else";
           card.dataset.encryptBrandId="another-brand";
         }
         pane.scrollTop=0;
       }
       pane.onscroll=()=>{if(!loaded&&pane.scrollTop+pane.clientHeight>=pane.scrollHeight&&mode!=="stall"){loaded=true;void load(2)}};
       void load(1)
     </script>`,
      });
    }
    if (pathname !== "/wapi/zpgeek/job/list.json") return route.abort();
    const last = route.request().url().endsWith("2");
    const ids = last ? ["B_2", "C-3"] : ["A-1", "B_2"];
    if (mode === "extra") ids.push("stray");
    return route.fulfill({
      json: {
        code: 0,
        zpData: {
          hasMore: !last,
          jobList: ids.map((id) => ({
            encryptJobId: id,
            encryptBrandId: "brand-01",
            bossInfo: { encryptBossId: "boss-02" },
            brandLogo: "//img.bosszhipin.com/logo.png?k=SECRET",
            jobName: "开发" + id,
            cityName: "杭州",
            brandName: "测试团队",
            jobExperience: "3年",
            salaryDesc: "30-45K·14薪",
            postDescription: "负责 Go 平台",
            securityId: "SECRET",
            bossName: "PRIVATE",
            hasChat: id === "B_2",
            bossActiveTimeDesc: "2天前活跃",
          })),
        },
      },
    });
  });
  return { page, calls, close: () => browser.close() };
}
async function run(t, mode, overrides = {}) {
  const f = await fixture(mode);
  t.after(() => f.close());
  const batches = [];
  const reason = await scanRecommendations(f.page, {
    site,
    interval: 1,
    waitMs: 700,
    signal: new AbortController().signal,
    commit: (b) => batches.push(b),
    ...overrides,
  });
  assert.ok(f.calls.every(([method, host, path]) => host === site && method === "GET" && path !== "/chat"));
  return { reason, batches };
}
test("CDP matches rendered IDs, scrolls a nested virtual list and strips private data", async (t) => {
  const { reason, batches } = await run(t, "normal");
  assert.equal(reason, "end");
  assert.deepEqual(
    batches.map((b) => b.jobs.map((j) => j.id)),
    [
      ["A-1", "B_2"],
      ["B_2", "C-3"],
    ],
  );
  const [a, b] = batches[0].jobs;
  assert.equal(a.companyId, "brand-01");
  assert.equal(a.recruiterId, "boss-02");
  assert.match(a.logoKey, /^[a-f0-9]{64}$/);
  assert.equal(a.min, 30);
  assert.equal(a.days, 2);
  assert.equal(a.jd, "负责 Go 平台");
  assert.equal(b.contacted, true);
  assert.doesNotMatch(JSON.stringify(batches), /SECRET|PRIVATE/);
});
test("CDP never declares coverage on ambiguous or restricted pages", async (t) => {
  for (const [mode, wanted, count] of [
    ["login", "login", 0],
    ["verify", "verification", 0],
    ["blocked", "restricted", 0],
    ["switch", "intent_changed", 1],
    ["stall", "stalled", 1],
    ["extra", "coverage_gap", 2],
    ["missing", "coverage_gap", 2],
    ["mismatch", "coverage_gap", 2],
  ]) {
    await t.test(mode, async (t) => {
      const { reason, batches } = await run(t, mode);
      assert.equal(reason, wanted);
      assert.equal(batches.length, count);
      if (mode === "mismatch") assert.equal(batches.flatMap((b) => b.jobs).length, 0);
    });
  }
});
test("stdio exposes only read-only BOSS tools, with explicit asynchronous collection and durable job search", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "boss-mcp-"));
  const path = join(dir, "fixture.db");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const boot = `
 import {bossServer} from "./scripts/mcp/boss-server.mjs";
 import {bossStore} from "./scripts/mcp/boss-store.mjs";
 import {StdioServerTransport} from "@modelcontextprotocol/server/stdio";
 const store=bossStore(process.argv[1],{page:async()=>null,close:async()=>{}},{cooldown:0,scan:async(_,o)=>{
   const job={id:"abc-1",title:"后端开发",city:"杭州",company:"示例",min:30,salary:"30K",jd:"Go 服务",days:1,contacted:false};
   o.commit({intent:"开发（杭州）",jobs:[job],observed:1,missing:0});
   o.commit({intent:"开发（杭州）",jobs:[job,{...job,id:"abc-2",contacted:true}],observed:2,missing:0});
   return "end";
 }});
 await bossServer(store).connect(new StdioServerTransport());
 `;
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: ["--input-type=module", "-e", boot, path] }),
  );
  t.after(() => client.close());
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, r.content[0].text.slice(0, 120));
    return r.structuredContent;
  };
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
    "cancel_collection",
    "collect_boss",
    "get_collection_status",
    "get_jobs",
    "search_jobs",
  ]);
  assert.equal((await call("get_collection_status")).status, "idle");
  assert.equal((await call("search_jobs")).total, 0);
  assert.ok((await client.callTool({ name: "collect_boss", arguments: { url: site } })).isError);
  assert.ok(
    (await client.callTool({ name: "get_jobs", arguments: { ids: ["abc-1", "abc-2"], includeImages: true } }))
      .isError,
  );
  const { id, status } = await call("collect_boss");
  assert.equal(status, "queued");
  let task;
  for (let i = 0; i < 20; i++) {
    task = await call("get_collection_status", { id });
    if (task.status === "completed") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(task.status, "completed");
  assert.equal(task.unique, 2);
  assert.equal(task.windows[1].unchanged, 1);
  const selected = await call("search_jobs", {
    filters: { shortlist: true, query: "Go" },
    rules: { cities: "杭州", minSalary: 25 },
  });
  assert.equal(selected.total, 1);
  assert.equal(selected.items[0].id, "abc-1");
  assert.equal((await call("get_jobs", { ids: ["abc-1"] })).items[0].jd, "Go 服务");
  assert.equal(
    (await call("search_jobs", { filters: { verdict: "fail" }, rules: { minSalary: 40 } })).total,
    2,
  );
});
test("a second client can cancel a scan and restart preserves committed windows", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "boss-store-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "jobs.db");
  const browser = { page: async () => null, close: async () => {} };
  const ready = Promise.withResolvers();
  const a = bossStore(path, browser, {
    scan: async (_, { signal, commit }) => {
      commit({ intent: "推荐", jobs: [{ id: "abc" }], observed: 1, missing: 0 });
      ready.resolve();
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      signal.throwIfAborted();
    },
  });
  const b = bossStore(path, browser);
  const task = a.start({});
  await Promise.race([
    ready.promise,
    a.finished().then(() => {
      throw Error("collection failed before checkpoint");
    }),
  ]);
  assert.equal(b.start({}).id, task.id);
  b.cancel(task.id);
  await a.finished();
  assert.equal(b.status().status, "cancelled");
  assert.equal(b.status().unique, 1);
  await a.close();
  await b.close();
  const db = new DatabaseSync(path);
  db.exec("UPDATE boss_tasks SET pid=0,status='running'");
  db.close();
  const recovered = bossStore(path, browser);
  assert.equal(recovered.status().reason, "interrupted");
  assert.equal(recovered.status().unique, 1);
  await recovered.close();
});

test("cache reuse is lazy, exact, independent of desktop history and safe on conflicting identities", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "applyst-image-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cachePath = join(dir, "desktop-copy.db");
  const path = join(dir, "jobs.db");
  const data = await run(t, "normal");
  const job = data.batches[0].jobs[0];
  const jobs = [
    job,
    { ...job, id: "other", companyId: "brand-other", logoKey: "different", recruiterId: "other" },
    { ...job, id: "anonymous", companyId: undefined, recruiterId: undefined },
    { ...job, id: "changed", avatarKey: "conflicting", logoKey: undefined },
  ];
  const chrome = { page: async () => null, close: async () => {} };
  const store = bossStore(path, chrome, {
    cachePath,
    cooldown: 0,
    scan: async (_, { commit }) => {
      commit({ intent: "推荐", jobs, observed: jobs.length, missing: 0 });
      return "end";
    },
  });
  store.start({});
  await store.finished();
  await store.close();
  const reopened = bossStore(path, chrome, { cachePath });
  t.after(() => reopened.close());
  const criteria = {
    cities: "",
    titles: "",
    company: "",
    blacklist: "",
    keywords: "",
    exclude: "",
    minSalary: 0,
    maxDays: 0,
    prefer: "",
  };
  const get = (id, images = true) => reopened.query(criteria, null, [id], images).items[0];
  const miss = { logo: null, avatar: null };
  assert.deepEqual(get(job.id).images, miss);
  const cache = new DatabaseSync(cachePath);
  cache.exec(
    "CREATE TABLE company_logos(company TEXT UNIQUE,source TEXT,image BLOB); CREATE TABLE recruiter_avatars(recruiter_key TEXT UNIQUE,source TEXT,image BLOB)",
  );
  const png = Buffer.from("89504e470d0a1a0a0000", "hex");
  const jpg = Buffer.from("ffd8ff01", "hex");
  cache
    .prepare("INSERT INTO company_logos VALUES(?,?,?)")
    .run(job.company, "https://img.bosszhipin.com/logo.png?k=SECRET", png);
  cache
    .prepare("INSERT INTO recruiter_avatars VALUES(?,?,?)")
    .run("boss-02", "https://img.bosszhipin.com/avatar.jpg", jpg);
  cache
    .prepare("INSERT INTO recruiter_avatars VALUES(?,?,?)")
    .run("thread:other", "https://img.bosszhipin.com/avatar.jpg", jpg);
  const plain = get(job.id, false);
  assert.equal(plain.companyId, "brand-01");
  assert.equal(plain.recruiterId, "boss-02");
  assert.doesNotMatch(JSON.stringify(plain), /images|logoKey|avatarKey|SECRET/);
  assert.deepEqual(get(job.id).images, {
    logo: "data:image/png;base64," + png.toString("base64"),
    avatar: "data:image/jpeg;base64," + jpg.toString("base64"),
  });
  for (const id of ["other", "anonymous", "changed"]) assert.deepEqual(get(id).images, miss);
  cache.exec("UPDATE company_logos SET image=zeroblob(524289); UPDATE recruiter_avatars SET image=x'010203'");
  assert.deepEqual(get(job.id).images, miss);
  cache.close();
});

test("conflicting card identifiers cannot authorize a cached logo or portrait", async (t) => {
  const { batches } = await run(t, "conflict");
  const first = batches[0].jobs[0];
  assert.equal(first.companyId, undefined);
  assert.equal(first.recruiterId, undefined);
  assert.equal(first.logoKey, undefined);
  assert.equal(first.avatarKey, undefined);
});
