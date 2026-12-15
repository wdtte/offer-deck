const assert = require("node:assert/strict");
const { test } = require("node:test");
const { needsConfirmation, requestedIgnore, clip, toolError } = require("../frontend/job-tools.ts");
const { renderPrompt, localDate, defaultPrompt } = require("../frontend/prompt.ts");
const { definitions } = require("../frontend/tool-definitions.ts");
test("experience search uses structured filters and retires repeatedly failing tools", () => {
  const {failedToolNames} = require("../frontend/job-tools.ts");
  assert.equal("run_readonly_sql" in definitions, false);
  const filters = {experiences:["1年以内","1-3年","经验不限"],exclude_titles:["高级","资深"]};
  assert.deepEqual(definitions.search_jobs.inputSchema.parse({filters}), {filters});
  const bad = {name:"aggregate_jobs",status:"error"};
  assert.equal(failedToolNames([bad,{name:bad.name,status:"ok"},bad]).size, 0);
  assert.deepEqual([...failedToolNames([bad,bad])], [bad.name]);
});
const { planningRequest, planningStep, planRequest, planRefusal } = require("../frontend/job-tools.ts");

test("job links coalesce repeated opens and allow retry after failure", async () => {
  const calls = [];
  const previous = global.window;
  const timers = [];
  global.window = {
    __TAURI__: { core: { invoke: async (_, { p }) => {
      calls.push(p.url);
      if (calls.length === 3) throw Error("open failed");
    } } },
    setTimeout: (fn) => timers.push(fn),
  };
  try {
    const { openJob } = await import("../frontend/desktop.ts");
    await Promise.all([openJob("a"), openJob("a")]);
    await openJob("a");
    await openJob("b");
    assert.deepEqual(calls, ["a", "b"]);
    timers.splice(0).forEach(fn => fn());
    await assert.rejects(openJob("a"), /open failed/);
    await openJob("a");
    assert.deepEqual(calls, ["a", "b", "a", "a"]);
    timers.forEach(fn => fn());
  } finally {
    if (previous === undefined) delete global.window;
    else global.window = previous;
  }
});

test("new application plans use the requested count and the available daily budget", () => {
  for (const [input, count] of [
    ["帮我做一个投递计划", 30], ["生成一份投递计划", 30],
    ["给我做一个50个岗位的投递计划", 50], ["做一百五十一个岗位的投递计划", 151],
    ["帮我做 ７ 个岗位的投递计划", 7], ["做12月22日的投递计划", 30],
    ["安排投递两百个职位", 200], ["投递计划，150个", 150],
    ["做一个岗位的投递计划", 1], ["投递计划，1,000个岗位", 1000],
  ]) {
    assert.ok(planningRequest(input), input);
    assert.equal(planRequest(input).count, count, input);
  }
  assert.equal(planRefusal(150), "");
  assert.match(planRefusal(151), /150/);
  assert.match(planRefusal(30, 121), /29/);
  assert.equal(planRefusal(30, 120), "");
  assert.match(planRefusal(1, 0, true), /耗尽/);
  assert.equal(planRequest("明天安排投递20个岗位").scheduled, true);
  assert.ok(definitions.search_jobs.inputSchema.safeParse({limit:150}).success);
});

test("confirmation flow only applies to candidate and schedule proposals", () => {
  assert.ok(planningRequest("帮我做一个投递计划"));
  assert.ok(planningRequest("基于已有候选做投递计划，不要附简历截图"));
  assert.ok(planningRequest("继续做投递计划，沿用上次的筛选和招呼要求"));
  assert.equal(planningRequest("只加入候选，先不做投递计划"), false);
  const plan = {daily: 2, start_date:"2026-12-15", end_date:"2026-12-15", rule:"selection",
    dry_run:true, reason:"匹配", options:[{job_id:2, greeting:"专属", attach:true}]};
  assert.ok(definitions.create_apply_plan.inputSchema.safeParse(plan).success);
  assert.ok(!definitions.create_apply_plan.inputSchema.safeParse({...plan, attach:"true"}).success);
  for (const text of ["只预览投递计划", "不要生成投递计划", "查看投递计划", "帮我看看岗位"])
    assert.equal(planningRequest(text), false);
  assert.ok(planningStep("mark_jobs", {status:"candidate"}));
  assert.ok(planningStep("create_apply_plan", {}));
  assert.equal(planningStep("mark_jobs", {status:"ignored"}), false);
});

test("prompt variables use local calendar and single-pass interpolation", () => {
  assert.equal(localDate(new Date(2026, 0, 2, 0, 5)), "2026-01-02");
  const context = {
    today: "2026-01-02",
    stats: "37",
    current_view: "rs_42",
    preferences: "{{stats}} $&",
  };
  assert.equal(
    renderPrompt("{{today}} {{ stats }} {{current_view}} {{preferences}} {{other}}", context),
    "2026-01-02 37 rs_42 {{stats}} $& {{other}}",
  );
  for (const key of Object.keys(context)) assert.ok(defaultPrompt.includes("{{" + key + "}}"));
  assert.equal(clip("😀😀", 1), "😀…（已截断）");
});

test("only explicitly numbered small changes can bypass the dialog", () => {
  const args = { target: { job_ids: [2] }, status: "ignored" };
  const preview = { changed: 1, rows: [{ id: 2 }] };
  const confirm = (text, a = args) => needsConfirmation(text, "mark_jobs", a, preview);
  assert.equal(confirm("忽略 #2"), false);
  for (const text of ["忽略 #21", "忽略所有 #2", "别忽略 #2", "忽略销售", "加入候选 #2", "是否忽略 #2"])
    assert.ok(confirm(text));
  assert.ok(confirm("忽略 #2", { ...args, target: { result_set_id: "rs_42" } }));
  assert.ok(confirm("忽略 #2", { ...args, target: { job_ids: Array(21).fill(2) } }));
  assert.ok(needsConfirmation("忽略 #2", "undo_last_operation", args, preview));
  assert.ok(!requestedIgnore("先不要忽略销售"));
  assert.ok(!requestedIgnore("看看已忽略的岗位"));
  assert.ok(requestedIgnore("把外包的先忽略掉"));
});

test("models choose tools directly and cannot supply unmanaged rules or commit flags", () => {
  assert.equal(Object.keys(definitions).length, 21);
  const history = definitions.get_job_conversation.inputSchema;
  assert.ok(history.safeParse({id:1,repliesOnly:true}).success);
  assert.ok(!history.safeParse({id:1,send:"hello"}).success);
  assert.ok(!history.safeParse({id:1,limit:31}).success);
  const refresh = definitions.refresh_recruiter_activity.inputSchema;
  assert.ok(refresh.safeParse({ id: 47 }).success);
  assert.ok(!refresh.safeParse({ id: 0 }).success);
  assert.ok(!refresh.safeParse({ id: 47, url: "https://example.org" }).success);
  assert.ok(definitions.discover_jobs);
  assert.ok(!definitions.sync_status.inputSchema.safeParse({enabled:true}).success);
  assert.ok(definitions.search_jobs.inputSchema.safeParse({ sort: "activity" }).success);
  assert.ok(!("identify_intent" in definitions));
  const classify = definitions.classify_jobs.inputSchema;
  assert.ok(classify.safeParse({ result_set_id: "rs_42" }).success);
  assert.ok(!classify.safeParse({ rule: "工程师", include: ["*"] }).success);
  assert.ok(definitions.aggregate_jobs.inputSchema.safeParse({ group_by: "tags" }).success);
  assert.ok(
    !definitions.mark_jobs.inputSchema.safeParse({
      target: { job_ids: [1] },
      status: "ignored",
      dry_run: false,
      reason: "test",
      commit: true,
    }).success,
  );
});

const { formatRules, parseRules, exampleRules, emptyRules } = require("../frontend/rule-json.ts");
test("one global JSON object holds arrays of glob patterns", () => {
  const saved = { include: ["*工程师*"], exclude: ["*老师", "*顾问"] };
  assert.deepEqual(JSON.parse(formatRules(saved)), { rules: saved });
  assert.deepEqual(parseRules(exampleRules).rules, saved);
  assert.deepEqual(parseRules(emptyRules).rules, { include: [], exclude: [] });
  const glob = { include: ["[初高]级?端*", "*P[0-9]*", "[[]*", "[*]"], exclude: ["[^A-Z]*"] };
  assert.deepEqual(parseRules(formatRules(glob)).rules, glob);
});
test("malformed or duplicate rules cannot silently replace a stored rule", () => {
  for (const raw of [
    "{",
    "{}",
    "[]",
    '{"工程师":{"include":[],"exclude":[]}}',
    '{"rules":{"include":["*"],"exclude":"x"}}',
    '{"rules":{"include":["*"],"include":["*x"],"exclude":[]}}',
    '{"rules":{"include":["*"],"except":[]}}',
    '{"rules":{"include":[1],"exclude":[]}}',
    '{"rules":{"include":["["],"exclude":[]}}',
    '{"rules":{"include":["*"],}}',
  ]) {
    assert.ok(parseRules(raw).error, raw);
  }
});
test("search accepts OR recall and independent hard filters", () => {
  assert.ok(
    definitions.search_jobs.inputSchema.safeParse({
      query: "后端 算法",
      sort: "relevance",
      filters: { keywords: ["Java"], exclude: ["实习"], salary_min_gte: 20 },
    }).success,
  );
  assert.ok(!definitions.classify_jobs.inputSchema.safeParse({ rule: "工程师" }).success);
});

const { modelHistory, recorder, recoveryState, resumeMessages } = require("../frontend/agent-trace.ts");

test("follow-up uses bounded tool pairs and never replays private diagnostics", () => {
  const messages = [
    { role: "user", content: "后端" },
    { role: "assistant", content: "找到 20 个" },
    { role: "user", content: "这些呢" },
  ];
  const calls = [
    {
      name: "search_jobs",
      callId: "call1",
      input: { query: "后端" },
      output: { result_set_id: "rs_42", total: 20, items: [{ title: "sensitive" }] },
    },
    { name: "get_job", input: { id: 8 }, output: { description: "sensitive" } },
    { name: "get_plan", input: {}, error: "sensitive" },
    { name: "search_jobs", input: { note: "sensitive" }, output: { total: 4 } },
    { name: "add_note", input: { note: "sensitive" }, output: { changed: 1 } },
  ];
  const history = modelHistory(messages, { 0: calls }, definitions);
  assert.deepEqual(
    history.map((m) => m.role),
    ["user", "assistant", "tool", "assistant", "user"],
  );
  assert.equal(history[1].content[0].toolCallId, history[2].content[0].toolCallId);
  assert.equal(history[2].content[0].output.value.result_set_id, "rs_42");
  assert.ok(!JSON.stringify(history).includes("sensitive"));
});
test("confirmation is recorded before the user responds and linked to the tool", async () => {
  const events = [];
  const log = recorder({ session: "s", turn: 2, run_id: "run", step: 1 }, async (op, p) => {
    events.push({ op, p });
    return 42;
  });
  const ask = log.confirmation("mark_jobs", "call1");
  assert.equal(
    await ask("req", 21, async () => {
      assert.equal(events.length, 1);
      return false;
    }),
    false,
  );
  assert.equal(events[0].p.call_id, "call1");
  assert.equal(events[1].p.status, "cancelled");
  assert.equal(events[1].p.id, 42);
});

test("tool failure receipt retains actionable details without local diagnostics", () => {
  assert.equal(toolError("岗位不存在，请重新查询\n at /Users/example"), "岗位不存在，请重新查询");
  assert.doesNotMatch(toolError("Authorization: Bearer sensitive"), /sensitive/);
  assert.doesNotMatch(toolError("读取 /Users/example 失败"), /example/);
});

test("resume uses current candidates and bounded successful searches without replaying payloads", () => {
  const calls = ["rs_1","rs_2","rs_3"].map(result_set_id => ({
    name:"search_jobs", status:"ok", output:{result_set_id,items:["private"]},
  }));
  calls.push(
    {name:"discover_jobs",status:"interrupted"},
    {name:"get_resume",status:"ok",output:{内容:"private"}},
    {name:"search_jobs",status:"error",output:{result_set_id:"rs_4"}},
    {name:"mark_jobs",status:"ok",input:{status:"candidate",target:{job_ids:[3,2]}},output:{changed:1}},
    {name:"create_apply_plan",status:"cancelled",output:{plan_id:"uncommitted"}},
  );
  const state = recoveryState({},calls,[2,3]);
  assert.deepEqual(state.handles,["rs_2","rs_3"]);
  assert.deepEqual(state.candidateIds,[3,2]);
  assert.equal(state.planId,undefined);
  assert.equal(state.discovered,true);
  assert.doesNotMatch(JSON.stringify(state),/private/);
  assert.deepEqual(recoveryState({},calls,[2]).candidateIds,[]);
  assert.equal(recoveryState({planId:"committed"},calls,[]).planId,"committed");
});

test("resume keeps both result sets without inventing tool calls in the active turn", () => {
  const history = [
    {role:"user", content:"制定投递计划"},
    {role:"assistant", content:"筛选中<｜｜DSML｜｜private"},
  ];
  const results = ["rs_1", "rs_2"].map(result_set_id => ({result_set_id, items:[{id:1}]}));
  const messages = resumeMessages(history, 0, results);
  assert.deepEqual(messages.map(m => m.role), ["user"]);
  assert.match(messages[0].content, /^制定投递计划/);
  assert.match(messages[0].content, /rs_1.*rs_2.*筛选中/);
  assert.doesNotMatch(messages[0].content, /private/);
  assert.equal(history[0].content, "制定投递计划");
  assert.deepEqual(resumeMessages(history.slice(0,1), 0, []), history.slice(0,1));
});

const { detailCollector } = require("../frontend/detail-collection.ts");
test("a queued job survives cooldown and shares its receipt with a drawer when the batch stops", async t => {
  let now=0;
  t.mock.method(Date,"now",()=>now);
  t.mock.method(global,"setTimeout",(fn,ms)=>{now+=ms;queueMicrotask(fn)});
  const calls=[],phases=new Set();
  const collect=detailCollector(async(op,p)=>{
    if(op!=="detail_status") return calls.push(op);
    if(now<600000) return {phase:"queued",syncing:true};
    if(now<610000) return {phase:"reading"};
    return {phase:"done",result:"read"};
  });
  const batch=collect(1,()=>{},()=>now>1000);
  const drawer=collect(1,phase=>phases.add(phase));
  assert.equal(await drawer,"read");
  await batch;
  assert.deepEqual(calls,["prioritize_detail"]);
  assert.deepEqual([...phases],["正在同步消息，补采排队中","正在读取岗位详情"]);
});

test("detail collection handles stop, missing receipts, specific errors and legacy results",async t=>{
  let now=0, cancels=0, status;
  t.mock.method(Date,"now",()=>now);
  t.mock.method(global,"setTimeout",(fn,ms)=>{now+=ms;queueMicrotask(fn)});
  const collect=detailCollector(async op=>{
    if(op==="detail_cancel") cancels++;
    if(op==="detail_status") return status;
  });
  await collect(2,undefined,()=>true);
  assert.equal(cancels,1);
  status={phase:"queued"};
  await assert.rejects(collect(2),/未接单/);
  status={phase:"reading"};
  await assert.rejects(collect(2),/已接单/);
  assert.equal(cancels,3);
  status={phase:"done",result:"blocked",message:"平台限流（429）"};
  await assert.rejects(collect(2),/429/);
  status="read";
  assert.equal(await collect(2),"read");
});

test("today's actual outreach uses verified contact usage, never plan completions", () => {
  const {asksActualToday,actualTodayReply}=require("../frontend/job-tools.ts");
  for (const input of ["今天一共投递了多少岗位？","我今天投递了多少个岗位？","今天我实际沟通了多少？","今天打招呼几次"]) assert.ok(asksActualToday(input));
  for (const input of ["今天投递计划完成了多少","昨天沟通了多少","今天投了几个岗位，帮我安排明天的计划"]) assert.ok(!asksActualToday(input));
  const plan={completed:52,failedJobs:4,used:60,greetingUsed:null};
  assert.match(actualTodayReply(plan),/Applyst.*52 个岗位.*失败.*4 个.*BOSS.*尚未核实/);
  assert.doesNotMatch(actualTodayReply(plan),/60/);
  assert.match(actualTodayReply({completed:0}),/0 个岗位.*尚未核实/);
  assert.doesNotMatch(actualTodayReply({}),/0 个岗位/);
  assert.doesNotMatch(actualTodayReply({...plan,greetingUsed:0}),/52|尚未核实/);
  for(const n of [0,89]) assert.match(actualTodayReply({...plan,greetingUsed:n,greetingAt:"20:07"}),new RegExp("20:07.*\\b"+n+" 个岗位"));
});
