const assert = require("node:assert/strict");
const { test } = require("node:test");
const { needsConfirmation, requestedIgnore, clip, toolError } = require("../frontend/job-tools.ts");
const { renderPrompt, localDate, defaultPrompt } = require("../frontend/prompt.ts");
const { definitions } = require("../frontend/tool-definitions.ts");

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
  assert.equal(Object.keys(definitions).length, 19);
  const refresh = definitions.refresh_recruiter_activity.inputSchema;
  assert.ok(refresh.safeParse({ id: 47 }).success);
  assert.ok(!refresh.safeParse({ id: 0 }).success);
  assert.ok(!refresh.safeParse({ id: 47, url: "https://example.org" }).success);
  assert.ok(definitions.discover_jobs);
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

const { modelHistory, recorder } = require("../frontend/agent-trace.ts");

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
