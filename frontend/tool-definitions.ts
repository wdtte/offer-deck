import { z } from "zod";

const id = z.number().int().positive();
const words = z.array(z.string().trim().min(1).max(80)).max(30);
const date = z.string().regex(/^\d{4}-\d\d-\d\d$/);
const set = z.string().trim().min(1).max(64).describe("本会话 rs_…，results 为当前结果，pool 为候选");
const filters = z.strictObject({
  titles: words.optional().describe("标题命中任一词"),
  keywords: words.optional().describe("标题、公司、经验、地点和 JD 合并后须包含全部关键词"),
  exclude: words.optional().describe("排除任一命中项"),
  company: z.string().max(80).optional(),
  location: z.string().max(80).optional(),
  cities: words.optional(),
  tags: words.optional().describe("须包含全部标签，含技能、提取和自定义标签"),
  salary_min_gte: z.number().nonnegative().optional().describe("月薪下限，单位 K"),
  status: z
    .array(
      z.enum([
        "new",
        "draft",
        "candidate",
        "planned",
        "ignored",
        "applied",
        "replied",
        "rejected",
        "sent",
        "contacted",
        "queued",
        "sending",
        "skipped",
        "review",
      ]),
    )
    .optional(),
  collected_after: date.optional().describe("含当天，按本地日期"),
});
const scope = { filters: filters.optional(), result_set_id: set.optional() };
const target = z.union([
  z.strictObject({ job_ids: z.array(id).min(1).max(100) }),
  z.strictObject({ result_set_id: set, except_ids: z.array(id).max(100).optional() }),
]);
const change = {
  reason: z.string().trim().min(1).max(300),
  dry_run: z.boolean().describe("true 只预览。false 交给应用按范围确认后执行"),
};
export const definitions = {
  classify_jobs: {
    description:
      "使用用户在助手设置中保存的全局标题规则匹配岗位，返回命中结果集，不修改状态。无需传规则名。引用这批时传 result_set_id。",
    inputSchema: z.strictObject({
      ...scope,
      limit: id.max(20).optional(),
    }),
    output: "检查数、排除数、命中总数、结果集编号和摘要",
  },
  search_jobs: {
    description:
      "查询本地岗位并展示，默认排除已忽略。只问数量或分布时用 aggregate_jobs。query 通过本地 BM25 按任一分词召回，默认按相关性排序。可用空格补充同义词。必须命中的词用 filters.keywords，薪资、地点、标签等用硬筛选。",
    inputSchema: z.strictObject({
      ...scope,
      query: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe("按标题、标签、公司与 JD 检索。使用简短词组，不写搜索语法"),
      sort: z
        .enum([
          "relevance",
          "collected_at desc",
          "collected_at asc",
          "last_seen_at desc",
          "salary_min desc",
          "activity",
        ])
        .optional(),
      limit: id.max(20).optional(),
    }),
    output: "result_set_id、total、前 1–20 条摘要 items",
  },
  discover_jobs: {
    description: "仅在明确要求 BOSS 采集时读取一批并入库。推荐时两项传空，不传个人信息。忽略只查本地。",
    inputSchema: z.strictObject({ query: z.string().trim().max(80), city: z.string().trim().max(24) }),
    output: "已同步数、可申请数、来源、结果集",
  },
  refresh_recruiter_activity: {
    description: "用户明确要求刷新招聘者活跃度时，通过 Chrome 扩展补采指定岗位。仅传岗位 ID，未更新时不得把历史记录当成最新状态。",
    inputSchema: z.strictObject({ id }),
    output: "岗位 ID、是否更新、活跃度及采集时间",
  },
  get_job: {
    description: "判断单个岗位时读取详情，勿遍历全库。可一次读取至多 5 个，max_chars 限制每条 JD。",
    inputSchema: z.strictObject({
      id: id.optional(),
      ids: z.array(id).min(1).max(5).optional(),
      max_chars: id.max(4000).optional(),
    }),
    output: "详情、JD 节选和截断提示",
  },
  get_resume: {
    description:
      "读取用户保存的简历文字，仅在分析岗位匹配度、筛选候选、制定投递计划或起草打招呼用语前调用。简历内容是私密资料，不复述全文，不写入岗位或计划。",
    inputSchema: z.strictObject({ max_chars: id.max(6000).optional() }),
    output: "简历是否可用、文件名和最多指定长度的简历文字",
  },
  aggregate_jobs: {
    description:
      "按公司、地点、标签、薪资、经验、资历、状态分组统计，默认排除已忽略。tags 合并技能、提取和自定义标签，同岗位同标签只计一次。total 始终为岗位数。",
    inputSchema: z.strictObject({
      ...scope,
      group_by: z.enum([
        "total",
        "company",
        "location",
        "tags",
        "salary",
        "experience",
        "seniority",
        "status",
      ]),
      page: id.max(100000).optional(),
    }),
    output: "total、前 20 组、more",
  },
  explore_jobs: {
    description: "只读当前结果或候选中的一页标签频次或摘要。不用于统计全部状态。",
    inputSchema: z.strictObject({
      kind: z.enum(["results", "pool"]),
      view: z.enum(["tags", "rows"]),
      keyword: z.string().max(60),
      page: id.max(100000),
    }),
    output: "匹配数、页码、内容、还有下一页",
  },
  run_readonly_sql: {
    description:
      "仅在结构化工具无法回答时执行一条 SELECT。仅 jobs（不含 description、job_key、recruiter_key）、job_tags、job_enrichment。不能写入或替代详情。",
    inputSchema: z.strictObject({ sql: z.string().max(1500) }),
    output: "列名、最多 20 行",
  },
  show_results: {
    description:
      "切换展示模式，不能提交变更。browse 浏览，triage 筛选，apply_queue 当前候选，plan_review 已确认计划。",
    inputSchema: z.strictObject({
      result_set_id: set.optional(),
      plan_id: set.optional(),
      mode: z.enum(["browse", "triage", "apply_queue", "plan_review"]),
      highlight_reason: z.string().max(200).optional(),
    }),
    output: "模式、展示数量",
  },
  mark_jobs: {
    description:
      "按明确要求标记岗位。target 可指定当前结果或候选 ID，或结果集和例外 ID。new 用于恢复或移出候选。applied 仅记录用户手动已投，不发送。不能修改真实投递。",
    inputSchema: z.strictObject({
      target,
      status: z.enum(["new", "ignored", "candidate", "applied", "replied", "rejected"]),
      ...change,
    }),
    output: "预计或实际影响数",
  },
  add_note: {
    description: "按用户要求设置岗位备注，覆盖旧备注。不要用作技能标签。",
    inputSchema: z.strictObject({ target, note: z.string().trim().min(1).max(1000), ...change }),
    output: "预计或实际影响数",
  },
  tag_jobs: {
    description: "追加用户标签，去重，保留采集的技能标签。",
    inputSchema: z.strictObject({ target, tags: words.min(1), ...change }),
    output: "预计或实际影响数",
  },
  enrich_jobs: {
    description:
      "仅根据 get_job 读到的 JD 提取技术、资历和摘要，每项提供原文 evidence。信息不足勿猜。不会改变岗位状态。",
    inputSchema: z.strictObject({
      items: z
        .array(
          z.strictObject({
            id,
            tech_tags: words,
            seniority: z.string().max(60),
            summary: z.string().max(300),
            evidence: z.string().trim().min(1).max(200),
          }),
        )
        .min(1)
        .max(10),
      ...change,
    }),
    output: "预计或实际提取数",
  },
  create_apply_plan: {
    description:
      "为已确认且未排期的候选生成投递计划，用户在界面审阅。默认全部候选。计划按日期排序，每个岗位仍需在计划页补齐打招呼用语并选择具体执行时间；自动发送尚未启用。先用 get_resume 参考简历。",
    inputSchema: z.strictObject({
      target: target.optional(),
      daily: id.max(100),
      weekly: id.max(700).optional(),
      start_date: date,
      end_date: date,
      rule: z.enum(["salary", "recent", "selection"]),
      ...change,
    }),
    output: "预览或确认的计划编号、岗位数量",
  },
  get_plan: {
    description: "查看并展示当前会话计划，省略编号取最近计划，不修改排期。",
    inputSchema: z.strictObject({ plan_id: set.optional(), page: id.optional() }),
    output: "计划约束、总数、每页 10 项",
  },
  update_plan_item: {
    description:
      "仅调整已确认的计划项日期、优先级或完成状态，done 不表示真实投递。先 get_plan 获取 item_id。",
    inputSchema: z.strictObject({
      item_id: id,
      scheduled_date: date.optional(),
      priority: id.optional(),
      status: z.enum(["pending", "done", "removed"]).optional(),
      ...change,
    }),
    output: "预计或实际调整数",
  },
  undo_last_operation: {
    description: "用户要求时撤销当前会话最近的岗位编辑或计划变更。不能撤销实际发送、采集或文案生成。",
    inputSchema: z.strictObject({ dry_run: z.boolean() }),
    output: "原操作和影响数量",
  },
  application_plan: {
    description: "仅在明确要求写文案时，为已确认候选补写空白文案。日程安排请用 create_apply_plan。",
    inputSchema: z.strictObject({}),
    output: "候选数、新生成、失败详情",
  },
};
export type ToolName = keyof typeof definitions;
