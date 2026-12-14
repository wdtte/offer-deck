// Only served by preview.mjs. No native bridge or network access.
const roles = [
  ["前端开发工程师", "云杉科技", "杭州", "25-35K", "React", "TypeScript"],
  ["高级前端工程师", "无界设计", "上海", "30-45K", "Vue", "Node.js"],
  ["全栈开发工程师", "千屿数据", "北京", "28-40K", "Node.js", "React"],
  ["产品设计师", "方圆工作室", "深圳", "20-35K", "Figma", "设计系统"],
  ["前端架构师", "白帆网络", "杭州", "35-55K", "React", "组件库"],
  ["AI 应用工程师", "知禾智能", "上海", "25-45K", "Python", "RAG"],
  ["交互设计师", "元点创新", "广州", "18-28K", "Figma", "交互设计"],
  ["后端开发工程师", "望川科技", "成都", "22-35K", "Go", "MySQL"],
];
const jobs = Array.from({ length: 47 }, (_, i) => {
  const [title, company, location, salary, ...tags] = roles[i % roles.length];
  const status = [
    "new",
    "draft",
    "new",
    "contacted",
    "new",
    "queued",
    "sent",
    "review",
    "ignored",
    "new",
    "applied",
  ][i % 11];
  const queued = ["queued", "review", "sent"].includes(status);
  const body = "你好，我对" + title + "岗位很感兴趣，有相关项目经验，希望能进一步了解团队的工作。";
  return {
    id: 47 - i,
    title,
    company,
    location,
    salary,
    tags,
    status,
    date: "2026-12-" + String(14 - Math.floor(i / 5)).padStart(2, "0"),
    experience: ["3-5 年", "5-10 年", "1-3 年"][i % 3],
    ready: 1,
    description:
      i % 15 === 14
        ? ""
        : "岗位职责\n\n参与核心产品的设计与迭代，与产品、设计及研发同事一起梳理用户需求，持续改善使用体验。\n\n任职要求\n\n熟悉 " +
          tags.join("、") +
          "，能够独立负责项目，关注细节，具有良好的沟通能力。",
    body: queued || status === "draft" ? body : "",
    confirmed: queued ? body : null,
    task: queued ? 100 + i : null,
  };
});
const topics = [
  "杭州前端岗位筛选",
  "准备技术面试",
  "优化项目经历",
  "对比两份岗位描述",
  "整理本周候选岗位",
  "求职方向与薪资预期",
];
const drafts = new Map();
const sessions = new Map(
  topics.map((title, i) => [
    "demo" + i,
    {
      title,
      messages: i
        ? [
            { role: "user", content: title },
            { role: "assistant", content: "你想先从哪个方向开始？" },
          ]
        : [
            { role: "user", content: "帮我看看杭州的前端岗位，优先考虑 React 和 TypeScript。" },
            {
              role: "assistant",
              content:
                "我找到了 **3 个岗位**，其中两个更符合你的技术方向。\n\n- **云杉科技 · 前端开发工程师**　25‑35K，侧重产品开发。\n- **白帆网络 · 前端架构师**　35‑55K，侧重组件库与工程化。",
            },
            { role: "user", content: "我更想做产品，先帮我准备第一个岗位的面试。" },
            {
              role: "assistant",
              content:
                "建议先准备一个你从需求讨论跟到上线的项目。面试时可以按这三个问题来讲。\n\n1. 用户遇到了什么问题？\n2. 你为什么选择现在的实现方案？\n3. 上线后，你怎么判断体验有改善？\n\n你最近做过哪个让用户少走几步的功能？",
            },
          ],
      traces: i
        ? {}
        : {
            0: [
              {
                name: "search_jobs",
                input: { city: "杭州" },
                output: { total: 3 },
                durationMs: 42,
              },
              {
                name: "show_results",
                input: { result_set_id: "results", mode: "browse" },
                output: { total: 3 },
                durationMs: 16,
              },
            ],
          },
    },
  ]),
);
let version = 1,
  running = false,
  rules = { include: [], exclude: [] },
  settings = {
    base: "https://example.invalid/v1",
    model: "preview",
    resume: "",
    image: "",
    filename: "",
  };
function page(p) {
  const scoped = jobs.filter((j) =>
    p.folder === "all" ? j.status !== "ignored" : j.status === p.folder,
  );
  const { location, experience, detail } = p.filters;
  const hits = scoped.filter(
    (j) =>
      (!location || j.location === location) &&
      (!experience || j.experience === experience) &&
      (!detail || (j.description ? "已补齐" : "待补采") === detail) &&
      [j.title, j.company, j.location, ...j.tags]
        .join(" ")
        .toLowerCase()
        .includes(p.q.trim().toLowerCase()),
  );
  const eligible = hits.filter((j) => ["new", "draft"].includes(j.status));
  const missing = hits.filter((j) => !j.description);
  if (p.kind) return (p.kind === "eligible" ? eligible : missing).map((j) => j.id);
  const page = Math.min(p.page, Math.ceil(hits.length / p.size) || 1);
  return {
    jobs: hits.slice((page - 1) * p.size, page * p.size),
    count: hits.length,
    page,
    size: p.size,
    options: {
      city: [...new Set(scoped.map((j) => j.location))],
      exp: [...new Set(scoped.map((j) => j.experience))],
    },
    counts: { queued: jobs.filter((j) => j.status === "queued").length },
    missing: missing.length,
    eligible: eligible.length,
  };
}
const connector = { browser: "Google Chrome", connected: false, logs: [] };
function recordActivity(level, task, detail, ago = 0) {
  connector.logs.unshift({ time: Date.now() - ago, level, task, detail });
  connector.logs.length = Math.min(100, connector.logs.length);
}
recordActivity("success", "岗位同步", "新增 12 个岗位，更新 3 个岗位", 310000);
recordActivity("success", "详情补采", "已补齐 8 个岗位的职位描述", 255000);
recordActivity("warning", "详情补采", "1 个岗位已下线", 214000);
recordActivity("info", "浏览器连接", "上次连接已断开", 180000);
recordActivity("info", "浏览器检测", "默认浏览器为 Google Chrome");
recordActivity("warning", "扩展检测", "未检测到 Applyst 扩展");

async function mock(op, p) {
  const row = jobs.find((j) => j.id === p.id);
  switch (op) {
    case "connector_preview":
      if (p.action === "install" && !connector.connected) {
        await new Promise((resolve) => setTimeout(resolve, 450));
        connector.version = "0.2.0";
        recordActivity("success", "扩展安装", "Applyst 0.2.0 已安装");
        await new Promise((resolve) => setTimeout(resolve, 450));
        connector.connected = true;
        recordActivity("success", "自动配对", "已与桌面应用建立连接");
      } else if (connector.connected) {
        recordActivity("success", "连接检查", "扩展响应正常");
      }
      return connector;
    case "session_list":
      return [...sessions].map(([id, { title }]) => ({ id, title }));
    case "session_read":
      return sessions.get(p.session);
    case "session_jobs":
      return {
        pool: p.session === "demo0" ? [47] : [],
        results: [],
        drafts: drafts.get(p.session) ?? {},
      };
    case "session_draft":
      drafts.set(p.session, { ...drafts.get(p.session), [p.id]: p.body });
      return true;
    case "session_save":
      sessions.set(p.session, { ...p.history, title: p.title });
      return true;
    case "session_delete":
      drafts.delete(p.session);
      return sessions.delete(p.session);
    case "assistant_rows":
      return jobs.filter((j) => p.ids?.includes(j.id));
    case "agent_tool":
      if (p.name === "context") return { total: jobs.length };
      if (p.name === "show_results")
        return { rows: p.session === "demo0" ? [jobs[0], jobs[4], jobs[16]] : [] };
      break;
    case "trace_start":
      return 1;
    case "trace_finish":
      return true;
    case "settings":
      return settings;
    case "configure":
      settings = p;
      return true;
    case "info":
      return { path: "浏览器模拟预览", key: "" };
    case "classification_rules":
      return { rules };
    case "save_classification_rules":
      rules = p.rules;
      return true;
    case "inbox_page":
    case "inbox_ids":
      return page(p);
    case "inbox_version":
      return version;
    case "discovery":
      return (running = p.enabled ?? running);
    case "job_detail":
      return row;
    case "ignore_many": {
      const selected = jobs.filter(
        (j) => p.ids.includes(j.id) && ["new", "draft"].includes(j.status),
      );
      selected.forEach((j) => (j.status = "ignored"));
      version++;
      return selected.length;
    }
    case "prioritize_detail":
      row.description = "已补采模拟岗位详情。";
      version++;
      return true;
    case "detail_status":
      return "read";
    case "authorize":
      throw Error("浏览器预览不会授权或发送消息");
    case "save":
      row.body = p.body;
      row.status = "draft";
      version++;
      return true;
    case "confirm":
      Object.assign(row, { task: 1000 + p.id, confirmed: p.body, status: "queued" });
      version++;
      return true;
    case "cancel":
      Object.assign(row, { task: null, confirmed: null, status: "draft" });
      version++;
      return true;
    case "sent":
    case "ignore":
    case "restore":
      row.status =
        op === "sent" ? "sent" : op === "ignore" ? "ignored" : row.body ? "draft" : "new";
      version++;
      return true;
  }
  throw Error("预览模式未连接此服务");
}
window.__TAURI__ = {
  core: {
    Channel: class {},
    async invoke(command, { op, p, channel }) {
      if (command === "agent_stream") {
        function sendChunk(delta, finish_reason = null) {
          const chunk = {
            id: "demo",
            created: 1,
            model: "preview",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta, finish_reason }],
          };
          channel.onmessage("data: " + JSON.stringify(chunk) + "\n\n");
        }
        for (const delta of [
          { reasoning_content: "本次预览使用**模拟岗位**。" },
          { reasoning_content: "\n\n比较维度为技术方向和工作地点。" },
          { content: "这是一条模拟回复，" },
          { content: "没有调用外部模型。" },
        ]) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          sendChunk({ role: "assistant", ...delta });
        }
        sendChunk({}, "stop");
        channel.onmessage("data: [DONE]\n\n");
        channel.onmessage(null);
        return;
      }
      return structuredClone(await mock(op, p));
    },
  },
};
