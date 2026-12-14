import { modelHistory, recorder, type TraceContext, type ConfirmTrace } from "./agent-trace";
import { clip, toolError, requestedIgnore, needsConfirmation } from "./job-tools";
import { AgentSettings, readPrompt, preferenceKey } from "./agent-settings";
import { definitions, type ToolName } from "./tool-definitions";
import { localDate, renderPrompt, rules } from "./prompt";
import { labels, phase, useConfirmation, PlanTable, type Plan } from "./agent-actions";
import * as React from "react";
import { createPortal } from "react-dom";
import { streamText, stepCountIs, tool, type ModelMessage } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

import { Trace, type Invocation } from "./ai-elements/trace";
import { Textarea } from "./textarea";
import { Conversation, ConversationContent } from "./ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "./ai-elements/message";
import { Sparkles, ArrowUp, PanelRightClose, Plus, X, Trash2 } from "lucide-react";
import { Button } from "./button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table";

type Job = {
  id: number;
  title: string;
  company: string;
  location: string;
  salary: string;
  experience: string;
  maybe_expired?: number;
  url: string;
  status: string;
  ready: boolean;
  body?: string;
};
const call = (op: string, p = {}) => (window as any).__TAURI__.core.invoke("call", { op, p });
const available = (ids: number[] | null): Promise<Job[]> => call("assistant_rows", { ids });
const invoke = (session: string, name: string, args: object = {}, params: object = {}) =>
  call("agent_tool", { session, name, args, ...params });
const modelFor = (context: TraceContext) =>
  createOpenAICompatible({
    name: "desktop",
    baseURL: "https://desktop.invalid",
    fetch: async (_, init) => {
      const core = (window as any).__TAURI__.core;
      const p = JSON.parse(String(init?.body));
      p.trace = { ...context, step: ++context.step };
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          const channel = new core.Channel();
          channel.onmessage = (line: string | null) => {
            if (line === null) controller.close();
            else controller.enqueue(encoder.encode(line));
          };
          core
            .invoke("agent_stream", { p, channel })
            .catch((error: unknown) => controller.error(new Error(String(error))));
        },
      });
      return new Response(body, {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  }).chatModel("configured");

export function Assistant() {
  const [open, toggle] = React.useState(false);
  const [page, show] = React.useState<"results" | "pool" | "plan" | null>(null);
  const [jobs, setJobs] = React.useState<Job[]>([]);

  const [pool, setPool] = React.useState<number[]>([]);
  const panelOpen = React.useRef(false);
  const confirmChange = useConfirmation();
  const [mode, setMode] = React.useState<"browse" | "triage">("browse");
  const [handle, setHandle] = React.useState("results");
  const [hint, setHint] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [plan, setPlan] = React.useState<Plan | null>(null);
  const [poolRows, setPoolRows] = React.useState<Job[]>([]);
  const [includeIgnored, setIgnored] = React.useState(false);
  const [insight, setInsight] = React.useState("");
  const [aggregate, setAggregate] = React.useState<{
    total: number;
    groups: { key: string; count: number }[];
    more: boolean;
    page: number;
    group_by: string;
  } | null>(null);
  const writes = React.useRef(Promise.resolve());
  function persistDraft(id: number, body: string, owner = session) {
    edit((prev) => ({ ...prev, [id]: body }));
    const save = writes.current.then(() => call("session_draft", { session: owner, id, body }));
    writes.current = save.catch((e) => warn(String(e)));
    return save;
  }
  const [selected, select] = React.useState<number[]>([]);
  const checkedIds = new Set(selected);
  const [drafts, edit] = React.useState<Record<number, string>>({});
  const [errors, report] = React.useState<Record<number, string>>({});
  const [messages, setMessages] = React.useState<ModelMessage[]>([]);
  const [traces, setTraces] = React.useState<Record<number, Invocation[]>>({});
  const [input, type] = React.useState("");
  const [session, setSession] = React.useState("");
  const [sessions, setSessions] = React.useState<{ id: string; title: string }[]>([]);
  const initialized = React.useRef(false);
  async function switchSession(id: string) {
    await writes.current;
    const lists = id
      ? await call("session_jobs", { session: id })
      : { pool: [], results: [], drafts: {} };
    const current = await available(lists.pool);
    const data = id ? await call("session_read", { session: id }) : { messages: [], traces: {} };
    const key = data.handle || "results";
    const result = id
      ? await invoke(id, "show_results", { result_set_id: key, include_ignored: !!data.includeIgnored })
      : { rows: [] };
    const restored =
      data.view === "plan"
        ? await invoke(id, "get_plan", { plan_id: data.planId }).catch(() => null)
        : null;
    setPlan(restored);
    setHandle(key);
    setIgnored(!!data.includeIgnored);
    setHint("");
    setNotice("");
    setInsight("");
    setAggregate(null);
    show(data.view === "plan" && !restored ? null : (data.view ?? null));
    setMode(data.mode === "triage" ? "triage" : "browse");
    setSession(id);
    setMessages(data.messages);
    setTraces(data.traces ?? {});
    type("");
    setPoolRows(current);
    setJobs(result.rows);

    setPool(lists.pool);
    edit(lists.drafts);
    report({});
    select([]);
  }
  React.useEffect(() => {
    if (!open || initialized.current) return;
    initialized.current = true;
    run(async () => {
      if (localStorage.offerCandidates) {
        const ids = JSON.parse(localStorage.offerCandidates);
        if (ids.length) await call("legacy_pool", { ids });
        localStorage.removeItem("offerCandidates");
      }
      const list = await call("session_list");
      setSessions(list);
      if (list.length) await switchSession(list[0].id);
    });
  }, [open]);
  const composer = React.useRef<HTMLTextAreaElement>(null);
  React.useLayoutEffect(() => {
    const field = composer.current;
    if (!field) return;
    const resize = () => {
      field.style.height = "auto";
      field.style.height = field.scrollHeight + "px";
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [input, open]);
  const [busy, status] = React.useState("");
  const [error, warn] = React.useState("");
  const candidates = poolRows;
  const visible = page === "pool" ? candidates : jobs;
  function navigate(next: typeof page) {
    confirmChange.cancel();
    show(next);
    select([]);
    setHint("");
    setInsight("");
    setAggregate(null);
  }
  const readOnlyResults = page === "results" && mode === "browse";
  const selectable =
    page === "pool"
      ? candidates
      : visible.filter((j) => ["new", "draft", "candidate"].includes(j.status));
  const selectableSet = new Set(selectable.map((j) => j.id));
  const chosen = candidates.filter((j) => checkedIds.has(j.id));
  async function remember(ids: number[], owner = session) {
    await writes.current;
    await call("session_set_jobs", { session: owner, kind: "pool", ids });
    edit((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => ids.includes(Number(id)))));
    report((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([id]) => ids.includes(Number(id)))),
    );
    setPool(ids);
    setPoolRows((prev) => prev.filter((row) => ids.includes(row.id)));
  }
  React.useEffect(() => {
    document.body.classList.toggle("chat-open", open);
    if (open && session) refresh(session, handle, includeIgnored).catch((e: unknown) => warn(String(e)));
  }, [open]);
  React.useEffect(() => {
    const leave = () => navigate(null);
    const nav = document.querySelector("nav")!;
    nav.addEventListener("click", leave);
    return () => nav.removeEventListener("click", leave);
  }, []);
  async function prepare(ids = pool, owner = session) {
    navigate("pool");
    const current = await available(ids);
    const failures: string[] = [];
    let count = 0;
    for (const j of current) {
      if ((drafts[j.id] ?? j.body)?.trim()) continue;
      status("正在撰写 · " + j.title);
      try {
        const body = await call("ai", {
          id: j.id,
          profile: localStorage.profile || "",
        });
        await persistDraft(j.id, body, owner);
        report((old) => ({ ...old, [j.id]: "" }));
        count++;
      } catch (e) {
        failures.push(j.id + " " + clip(toolError(String(e)), 300));
        report((old) => ({ ...old, [j.id]: String(e) }));
      }
    }
    return {
      候选数: current.length,
      失败数: failures.length,
      错误详情: clip(failures.join("\n")),
      新生成: count,
      状态: "请用户在候选页核对，尚未加入计划",
    };
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    status("处理中…");
    warn("");
    try {
      await action();
    } catch (e) {
      warn(String(e));
    } finally {
      status("");
    }
  }
  async function refresh(owner: string, key: string, ignored: boolean) {
    await writes.current;
    const lists = await call("session_jobs", { session: owner });
    const [current, result] = await Promise.all([
      available(lists.pool),
      invoke(owner, "show_results", { result_set_id: key, include_ignored: ignored, activate: true }),
    ]);
    setPool(lists.pool);
    setPoolRows(current);
    edit(lists.drafts);
    setJobs(result.rows);
    select([]);
    window.dispatchEvent(new Event("inbox-refresh"));
    return lists.pool as number[];
  }
  async function displayPlan(owner: string, args: any) {
    const data = await invoke(owner, "get_plan", args);
    setPlan(data);
    navigate("plan");
    const start = ((args.page || 1) - 1) * 10;
    const { rows, ...info } = data;
    return { ...info, items: rows.slice(start, start + 10).map(({ url, ...row }: any) => row) };
  }
  async function modify(
    owner: string,
    name: string,
    args: any,
    userText: string,
    recordConfirm?: ConfirmTrace,
  ) {
    await writes.current;
    const request = crypto.randomUUID();
    if (name === "enrich_jobs")
      args = { ...args, target: { job_ids: args.items.map((e: any) => e.id) } };
    const preview = await invoke(owner, name, args, { request });
    const count = preview.changed;
    if (!count) {
      setHint("无需修改");
      return { 状态: "无需修改", changed: 0 };
    }
    if (args.dry_run) {
      const summary = "预览 · " + labels[name] + "将影响 " + count + " 个岗位，尚未提交";
      setHint(summary);
      status(summary);
      return { 状态: summary, would_change: count };
    }
    if (!panelOpen.current) return { 状态: "已取消", changed: 0 };
    if (needsConfirmation(userText, name, args, preview)) {
      status("等待确认 · " + count + " 个岗位");
      const ask = () =>
        panelOpen.current ? confirmChange.ask(name, args, preview) : Promise.resolve(false);
      if (!(await (recordConfirm ? recordConfirm(request, count, ask) : ask())))
        return { 状态: "已取消", changed: 0 };
      status("正在保存…");
    }
    const result = await invoke(owner, name, args, {
      request,
      commit: true,
      expected: preview.expected,
      operation: preview.operation,
    });
    const text = labels[name === "mark_jobs" ? args.status : name] + " · " + result.changed + " 个岗位";
    setNotice(name === "undo_last_operation" ? "" : text);
    setHint("");
    setInsight("");
    setAggregate(null);
    return { ...result, 状态: text };
  }
  function mark(value: string) {
    manual("mark_jobs", {
      status: value,
      target: { job_ids: selected },
      reason: "用户手动选择 · " + labels[value],
    });
  }
  function manual(name: string, args: object) {
    run(async () => {
      const result = await modify(session, name, { ...args, dry_run: false }, "");
      if (!result.changed) return;
      await refresh(session, handle, includeIgnored);
      if (page === "plan") {
        if (result.action === "create_apply_plan") {
          setPlan(null);
          navigate("pool");
        } else await displayPlan(session, { plan_id: plan?.plan_id });
      }
    });
  }
  function send() {
    if (!input.trim()) return;
    const history: ModelMessage[] = [...messages, { role: "user", content: input.trim() }];
    const turn = history.length - 1;
    const id = session || crypto.randomUUID();
    const title = Array.from(String(history[0].content)).slice(0, 28).join("");
    let view = page;
    let currentMode = mode;
    let key = handle,
      ignored = includeIgnored,
      planId = plan?.plan_id;
    let currentPool = pool;
    const contextIds = { session: id, turn, run_id: crypto.randomUUID(), step: 0 };
    const log = recorder(contextIds, call);
    let snapshot = { ...traces };
    const save = async (messages: ModelMessage[]) => {
      await call("session_save", {
        session: id,
        title,
        history: {
          messages,
          traces: {},
          view,
          mode: currentMode,
          handle: key,
          includeIgnored: ignored,
          planId,
        },
      });
      setSession(id);
      setSessions((prev) => [{ id, title }, ...prev.filter((s) => s.id !== id)]);
    };
    async function trace<T extends Record<string, any>>(
      name: string,
      args: unknown,
      callId: string,
      cached: boolean,
      execute: () => Promise<T>,
    ) {
      const end = await log.begin("tool", name, args, callId, cached);
      const started = performance.now();
      const entry = { name, input: args, callId, cached };
      snapshot = { ...snapshot, [turn]: [...(snapshot[turn] ?? []), entry] };
      setTraces(snapshot);
      function finish(result: Partial<Invocation>) {
        result.durationMs = Math.round(performance.now() - started);
        snapshot = {
          ...snapshot,
          [turn]: snapshot[turn].map((item) => (item === entry ? { ...item, ...result } : item)),
        };
        setTraces(snapshot);
      }
      let output: T;
      try {
        output = await execute();
      } catch (e) {
        const error = String(e) || "工具执行失败";
        const failure = { 状态: "失败", 错误: toolError(error) };
        finish({ error, status: "error" });
        await end("error", failure, error);
        return failure;
      }
      const state =
        output.状态 === "已取消"
          ? "cancelled"
          : output.状态 === "失败"
            ? "error"
            : output.失败数
              ? "partial"
              : "ok";
      finish({ output, status: state });
      await end(state, output, state === "error" ? output.错误 : undefined);
      return output;
    }
    setMessages(history);
    type("");
    run(async () => {
      await save(history);
      const finishRun = await log.begin("run", "assistant", history[turn].content);
      let answer = "";
      try {
        await drive();
      } catch (e) {
        await finishRun("error", answer, String(e));
        throw e;
      }
      await finishRun("ok", answer);
      async function drive() {
        await writes.current;
        const stats = await invoke(id, "context");
        const context = {
          today: localDate(),
          stats: JSON.stringify(stats),
          current_view: JSON.stringify({
            mode:
              page === "plan" ? "plan_review" : page === "pool" ? "apply_queue" : page ? mode : "inbox",
            result_set_id: page === "results" ? handle : page === "pool" ? "pool" : null,
            plan_id: page === "plan" ? planId : undefined,
            count:
              page === "plan"
                ? plan?.rows.length
                : page
                  ? visible.length
                  : Number(document.getElementById("view-count")?.textContent || 0),
            candidates: candidates.length,
          }),
          preferences: localStorage.getItem(preferenceKey)?.trim() || "未设置",
        };
        const ignore = requestedIgnore(input);
        const previous = /这些|这批|这组|刚才的|上次结果|当前结果|搜索结果里/.test(input);
        const canDiscover =
          !ignore &&
          !previous &&
          !/只查本地|仅本地|不要|不用|先不|取消|停止/.test(input) &&
          /(发现|采集|推荐岗位|boss|直聘)/i.test(input);
        let stopped = false,
          readCount = 0;
        const seenDetails = new Set<number>();
        const cached = new Map<string, Promise<any>>();
        let discovery: string | undefined;

        let searched = false;
        function present(data: any, nextMode: "browse" | "triage") {
          key = data.result_set_id;
          setHandle(key);
          setJobs(data.rows);
          currentMode = nextMode;
          setMode(nextMode);
          navigate((view = "results"));
        }
        async function execute(name: ToolName, args: any, callId: string): Promise<any> {
          if (stopped || !panelOpen.current) throw Error("本轮操作已停止");
          if (
            name === "discover_jobs" ||
            name === "search_jobs" ||
            name === "aggregate_jobs" ||
            name === "classify_jobs"
          ) {
            const query = { ...args };
            let batch: number[] | undefined;
            if (name === "discover_jobs") {
              if (!canDiscover) throw Error("请明确要求采集 BOSS 岗位");
              const signature = JSON.stringify(args);
              if (discovery && discovery !== signature) throw Error("每轮只能采集一批岗位");
              discovery = signature;
              batch = await call("discover_jobs", args);
              query.scope_ids = batch;
              query.filters = { status: ["new", "draft", "candidate", "planned"] };
            } else if (previous && !query.result_set_id && !searched)
              query.result_set_id = view === "pool" ? "pool" : "results";
            if (
              (name === "search_jobs" || name === "classify_jobs") &&
              ignore &&
              !query.filters?.status?.length
            )
              query.filters = { ...query.filters, status: ["new", "draft", "candidate"] };
            if (name === "aggregate_jobs") {
              const data = await invoke(id, name, query);
              if (!view) navigate((view = "results"));
              setInsight("");
              setAggregate({ ...data, page: args.page ?? 1 });
              return data;
            }
            const data = await invoke(id, name === "classify_jobs" ? name : "search_jobs", query);
            searched = true;
            ignored = !!query.filters?.status?.includes("ignored");
            setIgnored(ignored);
            present(data, ignore || /加入候选|逐条筛选/.test(input) ? "triage" : "browse");
            if (data.examined != null)
              setHint(
                "标题分类" +
                  " · 检查 " +
                  data.examined +
                  " 条，排除 " +
                  data.excluded +
                  " 条，命中 " +
                  data.total +
                  " 条",
              );
            return {
              result_set_id: key,
              total: data.total,
              examined: data.examined,
              excluded: data.excluded,
              ...(batch
                ? { 已同步数: batch.length, 可申请数: data.total, 来源: args.query || "BOSS 推荐" }
                : {}),
              items: data.rows
                .slice(0, args.limit ?? 10)
                .map(({ id, title, company, salary, location, status, maybe_expired }: Job) => ({
                  id,
                  title,
                  company,
                  salary,
                  location,
                  status,
                  maybe_expired,
                })),
            };
          }
          if (name === "show_results") {
            if (args.mode === "plan_review") {
              const data = await displayPlan(id, { plan_id: args.plan_id });
              view = "plan";
              planId = data.plan_id;
              setHint(args.highlight_reason || "");
              return { mode: args.mode, total: data.total };
            }
            if (args.mode === "apply_queue") {
              const rows = await available(currentPool);
              setPoolRows(rows);
              navigate((view = "pool"));
              setHint(args.highlight_reason || "");
              return { mode: args.mode, total: rows.length };
            }
            const target =
              !args.result_set_id || args.result_set_id === "results" ? key : args.result_set_id;
            const data = await invoke(id, name, {
              result_set_id: target,
              activate: true,
              include_ignored: ignored,
            });
            present(data, args.mode);
            setHint(args.highlight_reason || "");
            return { mode: args.mode, total: data.total, result_set_id: key };
          }
          if (name === "get_job") {
            const ids: number[] = args.ids ?? (args.id ? [args.id] : []);
            if (!ids.length || (readCount += ids.length) > 10)
              throw Error("请指定岗位编号，每轮最多读取 10 个岗位");
            const items = await Promise.all(
              ids.map((job) =>
                invoke(id, name, {
                  id: job,
                  max_chars: Math.min(args.max_chars ?? 1600, Math.floor(5000 / ids.length)),
                }),
              ),
            );
            ids.forEach((n) => seenDetails.add(n));
            if (!view) navigate((view = "results"));
            setAggregate(null);
            setInsight(
              items
                .map((r) =>
                  [
                    r.title + " · " + (r.description || "暂无 JD") + (r.truncated ? "…" : ""),
                    r.note && "备注 · " + r.note,
                    r.reason && "原因 · " + r.reason,
                    r.summary,
                    [...(r.tags || []), ...(r.tech_tags || [])].join(" / "),
                  ]
                    .filter(Boolean)
                    .join("\n"),
                )
                .join("\n\n"),
            );
            return { items };
          }
          if (name === "get_plan") {
            const data = await displayPlan(id, args);
            view = "plan";
            planId = data.plan_id;
            return data;
          }
          if (name === "run_readonly_sql" || name === "explore_jobs") {
            const data =
              name === "explore_jobs"
                ? await call(name, { ...args, session: id })
                : await invoke(id, name, args);
            if (!view) navigate((view = "results"));
            setAggregate(null);
            setInsight(
              [data.columns, ...data.items]
                .filter(Boolean)
                .map((r) => r.join(" · "))
                .join("\n"),
            );
            return name === "explore_jobs"
              ? {
                  匹配数: data.total,
                  页码: args.page,
                  还有下一页: data.more,
                  内容: clip(JSON.stringify(data.items)),
                }
              : data;
          }
          if (name === "application_plan") {
            if (!/文案|招呼|起草/.test(input) || /不想|不要|无需|先不|不用|取消/.test(input))
              throw Error("请明确要求为候选起草文案");
            view = "pool";
            return prepare(currentPool, id);
          }
          if (name === "enrich_jobs" && args.items.some((e: any) => !seenDetails.has(e.id)))
            throw Error("请先使用 get_job 核对本轮要提取的岗位");
          if (name === "mark_jobs" && args.status === "ignored" && !ignore)
            throw Error("用户没有要求忽略，请只展示岗位");
          const receipt = await modify(id, name, args, input, log.confirmation(name, callId));
          if (receipt.状态 === "已取消") {
            stopped = true;
            return receipt;
          }
          if (receipt.changed) {
            currentPool = await refresh(id, key, ignored);
            if (name === "create_apply_plan" || name === "update_plan_item") {
              const data = await displayPlan(id, { plan_id: receipt.plan_id ?? planId });
              view = "plan";
              planId = data.plan_id;
            } else if (name === "undo_last_operation" && view === "plan") {
              if (receipt.action === "create_apply_plan") {
                setPlan(null);
                planId = undefined;
                navigate((view = "pool"));
              } else await displayPlan(id, { plan_id: planId });
            } else if (name === "mark_jobs" && args.status === "candidate") navigate((view = "pool"));
          }
          return receipt;
        }
        // Serialize calls so parallel model requests cannot replace a pending confirmation.
        let chain = Promise.resolve();
        const tools = Object.fromEntries(
          (Object.keys(definitions) as ToolName[]).map((name) => {
            const { inputSchema, description } = definitions[name];
            return [
              name,
              tool({
                description,
                inputSchema,
                execute: (args: any, { toolCallId }: { toolCallId: string }) => {
                  const cacheKey = JSON.stringify([name, args]);
                  const once =
                    name === "discover_jobs" || name === "application_plan" || "dry_run" in args;
                  const hit = once ? cached.get(cacheKey) : undefined;
                  const out = chain.then(() =>
                    trace(name, args, toolCallId, !!hit, () => hit ?? execute(name, args, toolCallId)),
                  );
                  chain = out.then(
                    () => undefined,
                    () => {
                      stopped = true;
                    },
                  );
                  if (once) cached.set(cacheKey, out);
                  return out;
                },
              }),
            ];
          }),
        );
        const result = streamText({
          model: modelFor(contextIds),
          tools,
          messages: modelHistory(history, traces, definitions),
          system: renderPrompt(readPrompt(), context) + rules,
          maxRetries: 0,
          stopWhen: stepCountIs(16),
          prepareStep: () => {
            if (stopped) return { activeTools: [], toolChoice: "none" as const };
            return {
              activeTools: Object.keys(tools).filter((n) => n !== "discover_jobs" || canDiscover),
            };
          },
        });

        try {
          for await (const event of result.fullStream) {
            if (event.type === "error") throw event.error;
            // Invalid calls are rejected by the SDK before our execute callback runs.
            if (event.type === "tool-error") {
              if (!event.dynamic) throw event.error;
              const { toolName: name, toolCallId: callId, input } = event;
              const error = String(event.error);
              const end = await log.begin("tool", name, input, callId);
              await end("error", undefined, error);
              const entry = { name, input, callId, error, status: "error" };
              snapshot = { ...snapshot, [turn]: [...(snapshot[turn] ?? []), entry] };
              setTraces(snapshot);
            }
            if (event.type === "text-delta") {
              answer += event.text;
              setMessages([...history, { role: "assistant", content: answer }]);
            }
          }
          if (answer.includes("<｜｜DSML｜｜")) {
            answer = answer.split("<｜｜DSML｜｜")[0];
            throw Error("模型返回了文本形式的工具调用，未执行该调用");
          }

          if (!answer) answer = "请查看中间页的处理结果。";
        } finally {
          stopped = true;
          confirmChange.cancel();
          await chain;
          const completed: ModelMessage[] = answer
            ? [...history, { role: "assistant", content: answer }]
            : history;
          setMessages(completed);
          await save(completed);
        }
      }
    });
  }
  function queue() {
    run(async () => {
      const fresh = await available(pool);
      const done: number[] = [];
      for (const j of chosen) {
        const body = (drafts[j.id] ?? j.body ?? "").trim();
        try {
          const now = fresh.find((r) => r.id === j.id);
          if (!now || now.body !== j.body || now.title !== j.title || now.company !== j.company)
            throw Error("岗位或草稿已变化，请重新核对");
          if (!body || !now.ready) throw Error("请补齐文案及招聘者信息");
          if (body !== now.body) await call("save", { id: j.id, body });
          await call("confirm", { id: j.id, body, attach: false });
          done.push(j.id);
        } catch (e) {
          report((old) => ({ ...old, [j.id]: String(e) }));
        }
      }
      await remember(pool.filter((id) => !done.includes(id)));
      await refresh(session, handle, includeIgnored);
      select(selected.filter((id) => !done.includes(id)));
      if (done.length === candidates.length) {
        navigate(null);
        document.getElementById("outbox")?.click();
      } else warn("已加入待投递 " + done.length + " 条，失败 " + (chosen.length - done.length) + " 条");
    });
  }
  if (!open)
    return createPortal(
      <Button
        variant="outline"
        id="chat-trigger"
        title="展开求职助手"
        onClick={() => {
          panelOpen.current = true;
          toggle(true);
        }}
      >
        <Sparkles size={17} />
        求职助手
      </Button>,
      document.getElementById("assistant-toggle")!,
    );
  return (
    <>
      {confirmChange.dialog}
      <aside
        className="chat-panel fixed inset-y-0 right-0 flex flex-col border-l bg-background pt-10 text-sm text-foreground"
        aria-label="求职助手"
      >
        <div className="flex items-center gap-1 px-4 pb-3">
          <Sparkles size={17} />
          <strong className="flex-1 pl-1 font-semibold">求职助手</strong>
          <AgentSettings count={candidates.length} />
          <Button
            variant="ghost"
            size="icon-sm"
            title="新建会话"
            disabled={!!busy}
            onClick={() => run(() => switchSession(""))}
          >
            <Plus size={16} />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title="删除当前会话"
            disabled={!!busy || !session}
            onClick={() => {
              if (confirm("删除当前会话、候选、计划和撤销记录？全局岗位标记和备注将保留。"))
                run(async () => {
                  await call("session_delete", { session });
                  const rest = sessions.filter((s) => s.id !== session);
                  setSessions(rest);
                  await switchSession(rest[0]?.id || "");
                });
            }}
          >
            <Trash2 size={16} />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title="收起助手"
            onClick={() => {
              panelOpen.current = false;
              navigate(null);
              toggle(false);
            }}
          >
            <PanelRightClose size={17} />
          </Button>
        </div>
        <select
          aria-label="切换会话"
          className="mx-4 mb-3 h-8 shrink-0 rounded-md border bg-background px-2 text-sm text-foreground"
          disabled={!!busy}
          value={session}
          onChange={(e) => {
            const id = e.target.value;
            run(() => switchSession(id));
          }}
        >
          <option value="">新会话</option>
          {sessions.map((s, i) => (
            <option key={s.id} value={s.id}>
              {i + 1}. {s.title}
            </option>
          ))}
        </select>
        <div className="mx-4 flex h-9 items-center rounded-lg bg-muted p-[3px]">
          {(["results", "pool", "plan"] as const).map((p) => (
            <Button
              key={p}
              size="sm"
              variant="ghost"
              className="h-full flex-1 rounded-md text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              aria-pressed={page === p}
              disabled={!!busy}
              onClick={() =>
                p === "plan"
                  ? run(async () => {
                      await displayPlan(session, {});
                    })
                  : navigate(p)
              }
            >
              {p === "plan"
                ? "投递计划"
                : p === "pool"
                  ? "候选 · " + candidates.length
                  : "搜索结果 · " + jobs.length}
            </Button>
          ))}
        </div>
        <Conversation key={session} className="chat-log min-h-0">
          <ConversationContent>
            {messages.map((m, i) => (
              <React.Fragment key={i}>
                <Message key={i} from={m.role === "user" ? "user" : "assistant"}>
                  <MessageContent className="chat-text break-words leading-relaxed">
                    <MessageResponse
                      isAnimating={!!busy && i === messages.length - 1 && m.role === "assistant"}
                    >
                      {String(m.content)}
                    </MessageResponse>
                  </MessageContent>
                </Message>
                {traces[i] && <Trace calls={traces[i]} />}
              </React.Fragment>
            ))}
          </ConversationContent>
        </Conversation>
        {notice && (
          <div className="flex items-center justify-between px-4 text-xs" role="status">
            {notice}
            <Button
              disabled={!!busy}
              size="sm"
              variant="ghost"
              onClick={() => manual("undo_last_operation", {})}
            >
              撤销
            </Button>
          </div>
        )}
        {error && (
          <div className="max-h-24 overflow-auto break-words px-4" role="alert">
            {error}
          </div>
        )}
        {busy && (
          <span className="px-4 text-muted-foreground" role="status">
            {busy}
          </span>
        )}
        <form
          className="m-4 flex items-end gap-2 rounded-xl border border-input bg-background p-1.5 shadow-xs focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/50"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <Textarea
            rows={1}
            ref={composer}
            className="max-h-40 min-h-8 min-w-0 flex-1 resize-none border-0 px-2 py-1.5 text-sm leading-5 shadow-none focus-visible:ring-0"
            aria-label="消息"
            placeholder="输入消息…"
            value={input}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!busy) send();
              }
            }}
          />
          <Button
            className="rounded-full"
            size="icon-sm"
            title="发送消息"
            type="submit"
            disabled={!!busy || !input.trim()}
          >
            <ArrowUp size={17} />
          </Button>
        </form>
      </aside>
      {page &&
        createPortal(
          <section className="agent-page">
            <div className="chat-bar">
              <strong>
                {page === "plan"
                  ? "投递计划"
                  : page === "pool"
                    ? "候选岗位"
                    : mode === "triage"
                      ? "筛选岗位"
                      : "搜索结果"}{" "}
                · {page === "plan" ? plan?.rows.length : visible.length}
              </strong>
              {page === "results" ? (
                <>
                  <Button
                    disabled={!!busy}
                    variant="outline"
                    onClick={() => {
                      select([]);
                      setMode(mode === "browse" ? "triage" : "browse");
                    }}
                  >
                    {mode === "browse" ? "筛选" : "浏览"}
                  </Button>
                  {mode === "triage" && (
                    <>
                      <Button
                        disabled={!!busy || !selected.length}
                        variant="ghost"
                        onClick={() => select([])}
                      >
                        跳过
                      </Button>
                      <Button
                        disabled={!!busy || !selected.length}
                        variant="outline"
                        onClick={() => mark("ignored")}
                      >
                        忽略
                      </Button>
                      <Button disabled={!!busy || !selected.length} onClick={() => mark("candidate")}>
                        加入候选
                      </Button>
                    </>
                  )}
                </>
              ) : page === "pool" ? (
                <>
                  <span>已选 {chosen.length}</span>
                  <Button
                    variant="ghost"
                    disabled={!!busy || !chosen.length}
                    onClick={() => mark("new")}
                  >
                    移出候选
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!!busy || !chosen.length}
                    onClick={() => mark("applied")}
                  >
                    标记已投
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!!busy || !chosen.length}
                    onClick={() =>
                      run(async () => {
                        await prepare(selected);
                      })
                    }
                  >
                    补写文案
                  </Button>
                  <Button disabled={!!busy || !chosen.length} onClick={queue}>
                    加入待投递（仅文字）
                  </Button>
                </>
              ) : null}
              <Button variant="ghost" size="icon-sm" title="返回收件箱" onClick={() => navigate(null)}>
                <X size={17} />
              </Button>
            </div>
            {aggregate && (
              <div className="max-h-56 shrink-0 overflow-auto rounded-md border p-3 text-sm">
                <div className="mb-2 flex items-center gap-2">
                  <strong>
                    {
                      (
                        {
                          company: "公司",
                          location: "地点",
                          salary: "月薪下限",
                          experience: "经验",
                          status: "状态",
                          tags: "标签",
                          seniority: "资历",
                          total: "合计",
                        } as Record<string, string>
                      )[aggregate.group_by]
                    }
                    分布 · {aggregate.total} 个岗位
                  </strong>
                  <span>
                    第 {aggregate.page} 页 {aggregate.more ? " · 还有更多" : ""}
                  </span>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    title="关闭统计"
                    onClick={() => setAggregate(null)}
                  >
                    <X size={15} />
                  </Button>
                </div>
                {aggregate.groups.map(({ key, count }, i) => (
                  <div key={i} className="flex items-center gap-3 py-1">
                    <span className="w-1/3 truncate" title={key}>
                      {aggregate.group_by === "status" ? phase(key) : key}
                    </span>
                    <div className="flex-1 rounded bg-muted">
                      <div
                        className="h-2 rounded bg-primary"
                        style={{ width: (100 * count) / Math.max(aggregate.total, 1) + "%" }}
                      />
                    </div>
                    <span className="w-12 text-right">{count}</span>
                  </div>
                ))}
                {aggregate.group_by === "tags" && (
                  <small>每个标签按岗位去重，一个岗位可以有多个标签。</small>
                )}
              </div>
            )}
            {hint && <div className="text-sm text-muted-foreground">{hint}</div>}
            {insight && (
              <div className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-sm">
                {insight}
              </div>
            )}
            {page === "plan" ? (
              plan && (
                <PlanTable
                  plan={plan}
                  busy={!!busy}
                  update={(args) => manual("update_plan_item", args)}
                />
              )
            ) : (
              <div className={page === "pool" ? "list-card candidate-list" : "agent-scroll"}>
                <Table aria-label={page === "pool" ? "候选岗位" : "搜索结果"}>
                  <TableHeader>
                    <TableRow>
                      {!readOnlyResults && (
                        <TableHead>
                          <input
                            type="checkbox"
                            aria-label="全选"
                            disabled={!!busy || !selectable.length}
                            checked={
                              !!selectable.length && selectable.every((j) => checkedIds.has(j.id))
                            }
                            ref={(node) => {
                              if (node)
                                node.indeterminate =
                                  !node.checked && selectable.some((j) => checkedIds.has(j.id));
                            }}
                            onChange={(e) => select(e.target.checked ? selectable.map((j) => j.id) : [])}
                          />
                        </TableHead>
                      )}
                      <TableHead>{page === "pool" ? "标题" : "岗位 / 公司"}</TableHead>
                      <TableHead>{page === "pool" ? "薪资" : "城市 / 薪资"}</TableHead>
                      <TableHead>{page === "pool" ? "打招呼用语" : "经验"}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!visible.length && !aggregate && !insight && (
                      <TableRow>
                        <TableCell colSpan={readOnlyResults ? 3 : 4}>
                          {page === "pool" ? "暂无候选岗位" : "暂无匹配岗位，可调整搜索条件"}
                        </TableCell>
                      </TableRow>
                    )}
                    {visible.map((j) => {
                      const locked = !selectableSet.has(j.id);
                      const checked = checkedIds.has(j.id);
                      return (
                        <TableRow key={j.id} data-state={checked ? "selected" : undefined}>
                          {!readOnlyResults && (
                            <TableCell>
                              <input
                                type="checkbox"
                                id={"pick-" + j.id}
                                aria-label={j.title}
                                checked={checked}
                                disabled={!!busy || locked}
                                onChange={(e) =>
                                  select(
                                    e.target.checked
                                      ? [...selected, j.id]
                                      : selected.filter((id) => id !== j.id),
                                  )
                                }
                              />
                            </TableCell>
                          )}
                          <TableCell>
                            <a
                              href={"#job-" + j.id}
                              className="candidate-title"
                              title={j.title}
                              onClick={(e) => {
                                e.preventDefault();
                                (window as any).openJob(j).catch((e: unknown) => warn(String(e)));
                              }}
                            >
                              {j.title}
                            </a>
                            <br />
                            <small>
                              #{j.id} · {j.company} {phase(j.status)}{" "}
                              {j.maybe_expired ? " · 可能失效" : ""}
                            </small>
                            {page === "pool" && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  call("open", { url: j.url }).catch((e: unknown) => warn(String(e)))
                                }
                              >
                                打开链接
                              </Button>
                            )}
                          </TableCell>
                          <TableCell>
                            {page === "results" && (
                              <>
                                {j.location}
                                <br />
                              </>
                            )}
                            {j.salary || "待补全"}
                          </TableCell>
                          <TableCell>
                            {page === "pool" ? (
                              <>
                                <Textarea
                                  rows={2}
                                  placeholder="待填写"
                                  disabled={!!busy}
                                  aria-label={j.title + "打招呼用语"}
                                  value={drafts[j.id] ?? j.body ?? ""}
                                  onChange={(e) => persistDraft(j.id, e.target.value)}
                                />
                                {errors[j.id] && <small role="alert">{errors[j.id]}</small>}
                              </>
                            ) : (
                              j.experience
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>,
          document.querySelector("main")!,
        )}
    </>
  );
}
