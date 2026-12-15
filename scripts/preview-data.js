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
const levels = ["在线","今日活跃","3日内活跃","7日内活跃","未知","未知","超过7天未活跃"];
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
    url: "https://example.invalid/job_detail/" + (47 - i) + ".html",
    ...(status === "contacted" ? {
      progress: i % 2 ? "可继续沟通" : "疑似拒绝",
      intent: i % 2 ? "可继续沟通" : "疑似拒绝", replied: 1, initiator: "me",
      chatTime: Math.floor(Date.now()/1000)-3600,
    } : status === "sent" ? {progress:"已读待回复",resumeSeen:new Date().toISOString()} : {}),
    contacted: ["contacted", "applied", "sent"].includes(status) ? 1 : null,
    title,
    company,
    location,
    salary,
    activityLabel: levels[i % levels.length],
    observedActivity: i % levels.length === 5 ? "在线" : undefined,
    recruiterName: i % 2 ? "王女士" : "周先生",
    recruiterRole: i % 2 ? "招聘经理" : "技术负责人",
    tags,
    status,
    date: new Date(Date.now() - i * 360000).toISOString(),
    observedAt: i % levels.length === 4 ? undefined : Math.floor(Date.now() / 1000) - (i % levels.length === 5 ? 86400 : i * 60),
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
if (new URLSearchParams(location.search).get("history") === "long") {
  const prompts = [
    "面试复盘",
    "对比岗位要求和项目经历，整理需要补充的技能和面试案例",
    "薪资范围分析",
    "整理投递计划",
    "筛选最近一周发布的岗位，优先考虑通勤方便的团队",
    "准备技术面试",
    "简历优化",
  ];
  while (topics.length < 300) {
    const index = topics.length;
    const [title, , city] = roles[index % roles.length];
    const number = String(index + 1).padStart(3, "0");
    topics.push(`${number} · ${city}${title} · ${prompts[index % prompts.length]}`);
  }
}
const drafts = new Map();
const previewTraces = [];
const previewPools = new Map();
const previewPlans = new Map();
const planSession = "4f54b751-e2bb-40ea-9c99-f7fa6c6a780a";
const sessions = new Map(
  topics.map((title, i) => [
    i === 1 ? planSession : "demo" + i,
    {
      title,
      messages: i
        ? [
            { role: "user", content: title },
            { role: "assistant", content: "你想先从哪个方向开始？" },
          ]
        : [
            { role: "user", content: "帮我看看杭州的前端岗位，优先考虑 React 和 TypeScript。", createdAt: "2026-12-13T09:56:00" },
            {
              role: "assistant",
              content:
                "我找到了 **3 个岗位**，其中两个更符合你的技术方向。\n\n- **云杉科技 · 前端开发工程师**　25‑35K，侧重产品开发。\n- **白帆网络 · 前端架构师**　35‑55K，侧重组件库与工程化。",
              createdAt: "2026-12-13T09:57:00",
            },
            { role: "user", content: "我更想做产品，先帮我准备第一个岗位的面试。", createdAt: "2026-12-13T10:35:00" },
            {
              role: "assistant",
              content:
                "建议先准备一个你从需求讨论跟到上线的项目。面试时可以按这三个问题来讲。\n\n1. 用户遇到了什么问题？\n2. 你为什么选择现在的实现方案？\n3. 上线后，你怎么判断体验有改善？\n\n你最近做过哪个让用户少走几步的功能？",
              createdAt: "2026-12-13T10:36:00",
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
    resume: "5 年前端开发经验，负责过 React 与 TypeScript 产品开发、组件库建设和性能优化。熟悉跨职能协作与用户体验改进。",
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
      (!p.filters.progress || p.filters.progress === j.progress ||
        (p.filters.progress === "对方已回复" && j.replied) ||
        (p.filters.progress === "已发简历" && j.resumeSeen) ||
        (p.filters.progress === "待我回复" && j.intent === "可继续沟通")) &&
      (p.filters.activity === "默认" ? p.folder !== "all" || j.activityLabel !== "超过7天未活跃" :
        !p.filters.activity || p.filters.activity === "全部" || p.filters.activity === j.activityLabel) &&
      (!location || j.location === location) &&
      (!experience || j.experience === experience) &&
      (!detail || (j.description ? "已补齐" : "待补采") === detail) &&
      [j.title, j.company, j.location, ...j.tags]
        .join(" ")
        .toLowerCase()
        .includes(p.q.trim().toLowerCase()),
  );
  if (p.activeFirst) hits.sort((a,b) => levels.indexOf(a.activityLabel)-levels.indexOf(b.activityLabel));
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
const connector = { browser: "Google Chrome", connected: false, logs: [], events: [
  {id:3,type:"Normal",object:"岗位 #47",source:"桌面端",reason:"已关联岗位",message:"已根据会话职位卡片补齐岗位详情",first:Date.now()-5000,last:Date.now()-5000,count:1},
  {id:2,type:"Warning",object:"会话 #12",source:"扩展",reason:"待关联",message:"职位与会话信息不一致",first:Date.now()-180000,last:Date.now()-60000,count:2},
  {id:1,type:"Normal",object:"求职意向",source:"扩展",reason:"定时采集",message:"已启动每 3 小时一次的推荐采集",first:Date.now()-11000000,last:Date.now()-200000,count:2}
] };
let sessionStart = 0;
let lastSync = 0;
let logId = 0;
function recordActivity(level, task, detail, ago = 0, titles) {
  connector.logs.unshift({ id: ++logId, time: Date.now() - ago, level, task, detail, titles });
  connector.logs.length = Math.min(100, connector.logs.length);
}
recordActivity("success", "岗位同步", "新增 12 个岗位，更新 3 个岗位", 310000);
recordActivity("success", "详情补采", "已补齐 8 个岗位的职位描述", 255000);
recordActivity("warning", "详情补采", "1 个岗位已下线", 214000);
recordActivity("info", "浏览器连接", "上次连接已断开", 180000);
recordActivity("info", "浏览器检测", "默认浏览器为 Google Chrome");
recordActivity("warning", "扩展检测", "未检测到 Applyst 扩展");

const today = new Date().toLocaleDateString("sv-SE",{timeZone:"Asia/Shanghai"});
const progress = {day:today,completed:0,scheduled:2,paused:false,greetingUsed:37,greetingRemaining:113,greetingAt:"09:18",
  attempts: 3, claimedJobs: 2, failedJobs: 2, get plannedJobs() { return this.scheduled + this.failedJobs; },
  get used() { return new Set([47,38,...[...plan].filter(([,r])=>r.status==="ready").map(([id])=>id)]).size; }};
const plan = new Map([
  [46, { item: 1, date: today, priority:1 }],
  [47, { item: 4, date: today, priority:4, status:"failed", task:201, executedAt:today+" 09:15:08", resettable:true, result:"未找到招聘者标识" }],
  [38, { item: 5, date: today, priority:5, status:"failed", task:202, executedAt:today+" 09:15:30", resettable:true, result:"未找到沟通入口" }],
  [45, { item: 2, date: today, priority:2 }],
  [43, { item: 3, date: "2025-01-01", priority:3, status:"expired" }],
]);
const detailStarted = new Map();
let lastReturn, syncStart;
async function mock(op, p) {
  const row = jobs.find((j) => j.id === Math.abs(p.id));
  switch (op) {
    case "deep_report":return [{name:"陈经理",reason:"历史起点未确认"},{name:"张女士",reason:""}];
    case "message_sync_progress": {
      if(!syncStart) return null;
      const elapsed=Date.now()-syncStart;
      const total=jobs.filter(j=>j.progress).length;
      return elapsed<1200 ? {seen:Math.floor(elapsed/200),processed:0,total:0}
        : {seen:total,processed:Math.min(total,Math.floor((elapsed-1200)/650)),total};
    }
    case "collect_messages": {
      syncStart=Date.now();
      const seenRows=jobs.filter(j=>j.progress).length;
      await new Promise(resolve=>setTimeout(resolve,2000+seenRows*650));
      syncStart=undefined;
      return p.deep?{seenRows,count:seenRows}:{seenRows,count:seenRows-1,unread:1,skipped:0};
    }
    case "open_messages":return true;
    case "conversation_list":return jobs.filter(j=>j.progress).map((j,i)=>({
      ...j,id:i===0?-j.id:j.id,avatar:i%2?undefined:"data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#bdd8ed"/><circle cx="20" cy="17" r="12" fill="#35435c"/><circle cx="20" cy="19" r="8" fill="#ffd7b3"/><circle cx="20" cy="42" r="15" fill="#417598"/></svg>'),recruiter:j.recruiterName,role:j.recruiterRole,at:Math.floor(Date.now()/1000)-i*700,
      incomingUnread:i===1,replyState:["待回复","未读","已读","未读"][i%4],preview:i===0?"你好，想和你进一步了解一下最近参与的项目和负责的工作内容，明天下午方便安排一次电话沟通吗？":j.intent==="疑似拒绝"?"抱歉，目前岗位不太合适。":j.intent?"明天下午方便面试吗？":"期待您的回复。"
    }));
    case "conversation_history":return {id:p.id,more:false,messages:[
      "您好，我想了解一下"+row.title+"这个岗位。",
      "你好，可以介绍一下最近的项目吗？😊",
      "我负责过企业工作台和数据看板，期待您的回复。",
      ...(row.intent?[row.id===44?"你好，想和你进一步了解一下最近参与的项目和负责的工作内容，明天下午方便安排一次电话沟通吗？":row.intent==="疑似拒绝"?"抱歉，目前岗位不太合适。":"明天下午方便面试吗？"]:[])
    ].map((text,i)=>({text,id:i+1,sender:i%2?"boss":"me",at:Math.floor(Date.now()/1000)-(3-i)*120})).filter(m=>!p.repliesOnly || m.sender==="boss").slice(-(p.limit||60))};
    case "delivery_progress":return progress;
    case "batch_pause": progress.paused=p.paused; return true;
    case "batch_reset_failed":
      if (p.items.some(r => !plan.get(r.id)?.resettable || plan.get(r.id).task !== r.task)) throw Error("计划已变化");
      for (const r of p.items) {
        Object.assign(plan.get(r.id), {status:"planned",date:today,task:null,executedAt:null,resettable:false,result:null});
        progress.scheduled++;
        progress.failedJobs--;
      }
      return true;
    case "batch_skip": {
      const items = p.items ?? [p];
      if (!items.length || new Set(items.map(item=>item.item)).size !== items.length ||
          items.some(({id,item,date}) => {
            const entry = plan.get(id);
            return !entry || entry.item !== item || (date && date !== entry.date) ||
              jobs.find(job=>job.id===id)?.contacted;
          })) throw Error("计划已变化，本次未取消，请重新选择");
      lastReturn = items.map(({id}) => ({
        id, entry: { ...plan.get(id) }, row: { ...jobs.find(job => job.id === id) }
      }));
      progress.undo = { token:crypto.randomUUID(), count:items.length };
      for (const {id} of items) {
        const entry = plan.get(id);
        if (entry.date === today) progress.scheduled--;
        plan.delete(id);
        Object.assign(jobs.find(job=>job.id===id), {status:"new", body:"", confirmed:null, task:null});
      }
      version++;
      return progress.undo;
    }
    case "batch_undo_skip": {
      if (!lastReturn || p.token !== progress.undo?.token ||
          lastReturn.some(({id}) => plan.has(id) || jobs.find(job => job.id === id)?.status !== "new"))
        throw Error("岗位已变化，无法撤销");
      const restored = lastReturn.map(({id,entry,row}) => {
        if (entry.status === "ready") entry.status = "planned";
        if (entry.date === today) progress.scheduled++;
        plan.set(id,entry);
        Object.assign(jobs.find(job => job.id === id),row);
        return {id,item:entry.item};
      });
      lastReturn = undefined;
      delete progress.undo;
      version++;
      return restored;
    }
    case "batch_preview": return {...progress,rows:(await mock("plan_rows",{})).filter(r=>r.date===today && r.status==="planned")};
    case "batch_authorize":
      if(!p.confirmed) throw Error("请确认");
      for(const r of p.expected.rows) plan.get(r.id).status="ready";
      return true;
    case "plan_rows":
      return jobs.filter(j => (j.task || plan.has(j.id)) && j.status !== "ignored").map(j => ({
        ...j, session: sessions.has(planSession) ? planSession : null, item: null, date: null,
        ...plan.get(j.id), time: plan.get(j.id)?.time || (j.task ? "14:00" : null), draft: j.body, body: j.confirmed ?? plan.get(j.id)?.body ?? j.body,
        status: j.task ? j.status : plan.get(j.id)?.status || ("planned"),
      }));
    case "plan_save":
    case "plan_enqueue":
      if (!p.item || plan.get(p.id)?.item !== p.item) throw Error("请先制定投递计划");
      plan.set(p.id, { ...plan.get(p.id), date: p.date, body:p.body, attach:p.attach });
      await mock("save", p);
      if (op === "plan_enqueue") await mock("confirm", p);
      return true;
    case "ai":
      return "您好，我关注到贵公司的" + row.title + "岗位，希望有机会与您聊聊团队的技术方向。";
    case "connector_preview":
      if (p.action === "install" && !connector.connected) {
        await new Promise((resolve) => setTimeout(resolve, 450));
        connector.version = "0.3.0";
        recordActivity("success", "扩展安装", "Applyst 0.3.0 已安装");
        await new Promise((resolve) => setTimeout(resolve, 450));
        connector.connected = true;
        recordActivity("success", "自动配对", "已与桌面应用建立连接");
      } else if (running && connector.connected && Date.now() - lastSync >= 15000) {
        lastSync = Date.now();
        recordActivity("success", "岗位同步", "同步 5 个岗位", 0,
          ["前端开发工程师", "交互设计师", "数据分析师", "后端开发工程师", "产品经理"]);
      }
      return { ...connector, logs: [...connector.logs] };
    case "session_list":
      return [...sessions].map(([id, { title, messages }]) => ({ id, title: messages.find(m => m.role === "user")?.content || title }));
    case "session_read": {
      const data = sessions.get(p.session);
      const traces = structuredClone(data.traces);
      const entries = previewTraces.filter(t => t.session === p.session);
      for (const t of entries.filter(t => t.kind === "tool" || t.kind === "model")) (traces[t.turn] ??= []).push(t);
      const run = entries.findLast(t => t.kind === "run");
      const recovery = run && ["error", "cancelled"].includes(run.status)
        ? { turn: run.turn, reason: run.status, runId: run.run_id } : undefined;
      return { ...data, traces, recovery };
    }
    case "session_jobs":
      return {
        pool: previewPools.get(p.session) ?? (p.session === "demo0" ? [47] : []),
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
      return jobs.filter((j) => p.ids?.includes(j.id) && !j.contacted);
    case "agent_tool":
      if (p.name === "get_plan" && previewPlans.has(p.session)) return previewPlans.get(p.session);
      if (p.name === "mark_jobs" && p.args.status === "candidate" || p.name === "create_apply_plan") {
        const planning = p.name === "create_apply_plan";
        const rows = p.args.target.job_ids.map((id, i) => {
          const option = p.args.options?.find(o=>o.job_id===id);
          const greeting = option?.use_draft ? drafts.get(p.session)?.[id] : option?.greeting || "";
          const attach = option?.attach ?? p.args.attach ?? false;
          return {
          greeting, attach, scheduled_date:p.args.start_date,
          ...jobs.find(j => j.id === id), from: planning ? "candidate" : "new",
          to: planning ? "planned" : "candidate", priority:i+1, date:p.args.start_date,
          items:planning ? [{plan:p.request, date:p.args.start_date, priority:i+1, status:"pending", greeting, attach}] : []
        }});
        if (p.commit && !p.args.dry_run) {
          if (planning) {
            previewPlans.set(p.session,{...p.args,plan_id:p.request,rows,total:rows.length});
            for (const r of rows) plan.set(r.id,{session:p.session, item:1000+r.id,date:r.scheduled_date,priority:r.priority,body:r.greeting,attach:r.attach});
          }
          else previewPools.set(p.session,[...new Set([...(previewPools.get(p.session) ?? (p.session === "demo0" ? [47] : [])),...p.args.target.job_ids])]);
        }
        return {rows, changed:rows.length, plan_id:planning ? p.request : undefined};
      }
      if (p.name === "sync_status") return { day: today, added: jobs.length, active: running };
      if (p.name === "context") return { total: jobs.length };
      if (p.name === "get_resume") return { 可用: true, 文件名: "模拟简历", 内容: settings.resume };
      if (p.name === "search_jobs") {
        await new Promise((resolve) => setTimeout(resolve, 80));
        const rows = jobs.slice(0, roles.length);
        return { rows, total: rows.length, result_set_id: "results" };
      }
      if (p.name === "show_results")
        return { rows: p.session === "demo0" ? [jobs[0], jobs[4], jobs[16]] : [] };
      break;
    case "trace_start":
      return previewTraces.push({ ...p, status: "running" });
    case "trace_finish":
      Object.assign(previewTraces[p.id - 1], p);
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
      if (p.enabled === true && !running) {
        running = true;
        sessionStart = Date.now();
        lastSync = sessionStart - 12000;
        connector.connected = true;
        connector.version = "0.3.0";
        recordActivity("info", "推荐采集", "已启动推荐采集");
      } else if (running && (p.enabled === false || Date.now() - sessionStart >= 600000)) {
        running = false;
        recordActivity("info", "推荐采集", "采集已停止");
      }
      return running;
    case "open_chat":
      if (!row?.exchanged && !row?.progress && row?.status !== "review") throw Error("未发现沟通记录");
      return true;
    case "open":
      if (!jobs.some(job => job.url === p.url)) throw Error("无效的模拟岗位");
      return true;
    case "job_detail":
      return { ...row };
    case "ignore_many": {
      const selected = jobs.filter(
        (j) => p.ids.includes(j.id) && ["new", "draft"].includes(j.status),
      );
      selected.forEach((j) => (j.status = "ignored"));
      version++;
      return selected.length;
    }
    case "prioritize_detail":
      detailStarted.set(p.ticket, Date.now());
      return true;
    case "detail_cancel":
      return detailStarted.delete(p.ticket);
    case "detail_status": {
      const elapsed = Date.now() - detailStarted.get(p.ticket);
      if (elapsed < 3000) return p.verbose ? {phase:elapsed < 1500 ? "queued" : "reading"} : null;
      detailStarted.delete(p.ticket);
      row.description ||= "已补采模拟岗位详情。";
      if (row.id === 47) {
        row.contacted = 1;
        row.exchanged = true;
        row.status = "contacted";
      } else if (row.id % 2 === 0) row.contacted ??= 0;
      row.activityLabel = "刚刚活跃";
      row.observedActivity = row.activityLabel;
      row.observedAt = Math.floor(Date.now() / 1000);
      version++;
      return p.verbose ? {phase:"done",result:"read"} : "read";
    }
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
        // Exercise the real tool and Markdown render paths with synthetic stream chunks.
        const last = p.messages.at(-1);
        if (last.content === "模拟 API 报错") {
          previewTraces.push({ ...p.trace, name: "preview", kind: "model", status: "error",
            httpStatus: 429, durationMs: 146, error: "rate_limit_exceeded\nToo many requests. Please retry later." });
          throw Error("HTTP 429");
        }
        if (p.messages.findLast(m=>m.role==="user")?.content === "帮我做一个投递计划") {
          const steps = [
            ["get_resume",{}],["search_jobs",{}],
            ["mark_jobs",{target:{job_ids:jobs.filter(j=>!j.contacted).slice(0,30).map(j=>j.id)},status:"candidate",reason:"模拟匹配",dry_run:true}],
            ["create_apply_plan",{daily:30,start_date:today,end_date:today,rule:"selection",reason:"模拟排期",dry_run:true}]
          ];
          const step = p.messages.slice(p.messages.findLastIndex(m=>m.role==="user")).filter(m=>m.role==="tool").length;
          if (steps[step] && p.tools?.length) {
            const [name,args] = steps[step];
            sendChunk({tool_calls:[{index:0,id:"planning_"+step,type:"function",function:{name,arguments:JSON.stringify(args)}}]});
            sendChunk({},"tool_calls");
          } else {
            sendChunk({content:"模拟回复"});
            sendChunk({},"stop");
          }
          channel.onmessage("data: [DONE]\n\n");
          channel.onmessage(null);
          return;
        }
        const search = last.role === "user" && last.content === "工具流式测试";
        const afterSearch = last.role === "tool";
        const longReply = last.content === "长回复测试" || afterSearch;
        const answer = longReply
          ? [
              "以下为模拟岗位，按技术方向整理。\n\n",
              ...roles.map(([title, company, city, salary, ...tags]) =>
                `- **${company} · ${title}**（${city}，${salary}）\n\n  重点关注 ${tags.join(" 和 ")}，可结合项目经历进一步筛选。\n\n`
              ),
              "以上为全部模拟岗位。接下来可以按城市或薪资筛选。",
            ]
          : ["这是一条模拟回复，", "没有调用外部模型。"];
        if (!afterSearch) {
          for (const reasoning_content of ["本次预览使用**模拟岗位**。", "\n\n比较维度为技术方向和工作地点。"]) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            sendChunk({ role: "assistant", reasoning_content });
          }
        }
        if (search) {
          sendChunk({ tool_calls: [{
            index: 0, id: "preview_" + p.trace.turn, type: "function",
            function: { name: "search_jobs", arguments: "{}" },
          }] });
        } else {
          const chunks = afterSearch ? answer.join("").match(/[\s\S]{1,3}/gu) : answer;
          for (const content of chunks) {
            await new Promise((resolve) => setTimeout(resolve, afterSearch ? 17 : 250));
            sendChunk({ role: "assistant", content });
          }
        }
        sendChunk({}, search ? "tool_calls" : "stop");
        channel.onmessage("data: [DONE]\n\n");
        channel.onmessage(null);
        return;
      }
      return structuredClone(await mock(op, p));
    },
  },
};
