import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { workflow } from "./workflow.mjs";
import { filters, rules, search } from "./screen.mjs";

const server = new McpServer({ name: "applyst-synthetic", version: "0.1.0" });
const generated = new URL("../../gen/mcp/", import.meta.url);
const db = workflow(
  process.argv.includes("--memory") ? ":memory:" : fileURLToPath(new URL("synthetic.db", generated)),
);
const tickets = new Map();
const run = z.uuid();
const id = z.string().regex(/^J\d+$/);
const greeting = z.string().min(1).max(500);
const text = z.string().trim().min(1).max(800);
const uri = (key) => "ui://applyst/" + key + ".html";
for (const key of ["jobs", "candidates", "log"]) {
  const html = await readFile(new URL(key + ".html", generated), "utf8");
  registerAppResource(server, key, uri(key), {}, async () => ({
    contents: [{ uri: uri(key), mimeType: RESOURCE_MIME_TYPE, text: html }],
  }));
}
function result(data, meta = {}) {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, _meta: meta };
}
function view(snapshot) {
  const { id, scan, rows, task } = snapshot;
  const meta = { snapshot };
  if (id && !task && !snapshot.discarded && snapshot.page === "candidates") {
    if (!tickets.has(id)) tickets.set(id, randomUUID());
    meta.ticket = tickets.get(id);
  }
  return result(
    {
      synthetic: true,
      page: snapshot.page,
      run: id || undefined,
      session: snapshot.session,
      version: snapshot.version,
      collection: snapshot.collection,
      total: rows.length,
      sessions: snapshot.sessions,
      deliveries: snapshot.history,
      scan,
      counts: Object.fromEntries(
        ["pass", "fail", "unknown"].map((v) => [v, rows.filter((j) => j.verdict === v).length]),
      ),
      candidates: snapshot.discarded ? [] : rows.filter((j) => j.analysis).map((j) => j.id),
      status: snapshot.discarded
        ? "discarded"
        : (task?.status ?? snapshot.collection?.status ?? (id ? "preview" : "idle")),
      items: task?.items.map(({ id, status, stage }) => ({ id, status, stage })),
      events: task?.events.slice(0, 10),
    },
    meta,
  );
}
function widget(name, description, shape, key, fn, appOnly = false) {
  registerAppTool(
    server,
    name,
    {
      description: "仅合成数据。" + description,
      inputSchema: z.strictObject(shape),
      _meta: { ui: { resourceUri: uri(key), ...(appOnly ? { visibility: ["app"] } : {}) } },
    },
    async (args) => view(await fn(args)),
  );
}
widget("show_jobs", "打开全部岗位和最近采集进度。只读本地库，不触发采集。", {}, "jobs", () => db.library());
widget(
  "collect_demo",
  "主动启动异步 CDP 合成采集。立即返回 collection.id，已有任务则复用。完成后用 search_jobs 查询。",
  {},
  "jobs",
  () => db.startCollection(),
);
server.registerTool(
  "get_collection_status",
  { description: "按采集 ID 查看进度、重复数和结果。", inputSchema: z.strictObject({ id: run }) },
  (a) => result(db.collection(a.id)),
);
widget(
  "screen_jobs",
  "应用完整规则。省略 run 从岗位库新建候选会话，传当前 run 在原会话重新筛选并生成示例分析。",
  { run: run.optional(), rules },
  "candidates",
  (a) => db.revise(a.run, a.rules),
);
const dataset = (run) => (run ? db.read(run) : db.library());
server.registerTool(
  "search_jobs",
  {
    description:
      "省略 run 查询当前岗位库，传 run 查询指定版本。按规则结果、是否可投、城市、月薪下限(K)、活跃天数、JD 等交叉筛选。含全部规则理由，优先技能命中多的在前。",
    inputSchema: z.strictObject({ run: run.optional(), filters: filters.prefault({}) }),
  },
  (a) => {
    const data = dataset(a.run);
    return result({ run: a.run, rules: data.rules, ...search(data.rows, a.filters) });
  },
);
server.registerTool(
  "get_jobs",
  {
    description: "省略 run 从岗位库按编号读取合成岗位的 JD 与规则明细。引用 JD 原文撰写分析。",
    inputSchema: z.strictObject({ run: run.optional(), ids: z.array(id).min(1).max(10) }),
  },
  (a) =>
    result({
      run: a.run,
      items: dataset(a.run)
        .rows.filter((j) => a.ids.includes(j.id))
        .map(({ scenario, analysis, ...j }) => j),
    }),
);
widget(
  "propose_candidates",
  "省略 run 从岗位库创建新会话，传最新 run 替换本会话候选。按优先顺序提交本轮候选，逐条提供推荐理由 why、风险 risk、JD 原文 evidence 与招呼 greeting。仅提案，等待用户在卡片确认。",
  {
    run: run.optional(),
    items: z
      .array(z.strictObject({ id, why: text, risk: text, evidence: text, greeting }))
      .min(1)
      .max(50),
  },
  "candidates",
  (a) => db.revise(a.run, null, a.items),
);
widget(
  "show_candidates",
  "传会话 ID 或任一历史版本作为 run，打开该会话最新版。省略则打开最近会话。",
  { run: run.optional() },
  "candidates",
  (a) => db.show("candidates", a.run),
);
widget(
  "discard_candidates",
  "用户要求舍弃重做时，传当前 run 舍弃未授权会话。再省略 run 调用 propose_candidates 新建。",
  { run },
  "candidates",
  (a) => {
    const data = db.discard(a.run);
    tickets.delete(a.run);
    return data;
  },
);
widget(
  "show_delivery",
  "按授权 run 打开独立任务和完整日志，省略则打开最近任务。",
  { run: run.optional() },
  "log",
  (a) => db.show("log", a.run),
);
widget(
  "authorize_demo",
  "候选 UI 专用。只向本地虚拟会话执行勾选项。",
  {
    run,
    ticket: z.uuid(),
    items: z
      .array(z.strictObject({ id, greeting, attach: z.boolean() }))
      .min(1)
      .max(50),
  },
  "log",
  (a) => {
    if (tickets.get(a.run) !== a.ticket) throw Error("请重新打开本批候选卡");
    const data = db.authorize(a.run, a.items);
    tickets.delete(a.run);
    return { ...data, page: "log" };
  },
  true,
);
widget(
  "control_demo",
  "在模拟卡片中暂停、继续或停止。",
  { run, action: z.enum(["pause", "resume", "stop"]) },
  "log",
  (a) => ({ ...db.control(a.run, a.action), page: "log" }),
  true,
);
await server.connect(new StdioServerTransport());
