import { modelHistory, recorder, type TraceContext, type ConfirmTrace } from "./agent-trace";
import { clip, toolError, requestedIgnore, needsConfirmation } from "./job-tools";
import { AgentSettings, readPrompt, preferenceKey } from "./agent-settings";
import { definitions, type ToolName } from "./tool-definitions";
import { refreshRecruiterActivity } from "./job-drawer";
import { localMinute } from "./recruiter";
import { localDate, renderPrompt, rules } from "./prompt";
import { labels, phase, useConfirmation, PlanTable, type Plan } from "./agent-actions";
import * as React from "react";
import { createPortal } from "react-dom";

import { streamText, stepCountIs, tool, type ModelMessage } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

import { Trace, type Invocation, type ReasoningPart } from "./ai-elements/trace";
import { Textarea } from "@/components/ui/textarea";
import {
  MessageScrollerProvider,
  MessageScroller,
  MessageScrollerViewport,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerButton,
  useMessageScroller,
  useMessageScrollerVisibility,
} from "@/components/ui/message-scroller";
import { ChatMessage, reactionKey, readReactions } from "./ai-elements/message";
import { toast } from "sonner";
import {
  ArrowUp,
  ChevronDown,
  Square,
  ExternalLink,
  Mic,
  Plus,
  X,
  Search,
  ListFilter,
  Bookmark,
  History,
  CalendarDays,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupTextarea,
  InputGroupButton,
} from "@/components/ui/input-group";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Progress } from "@/components/ui/progress";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { call } from "./desktop";
import { SessionRow, sessionTitleKey, type Session } from "./session-row";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "./cn";

import { recruiter, type Recruiter } from "./recruiter";
type Job = Recruiter & {
  id: number;
  title: string;
  company: string;
  location: string;
  salary: string;
  experience: string;
  maybe_expired?: number;
  collectedMinute?: string;
  activityMinute?: string;
  url: string;
  status: string;
  ready: boolean;
  body?: string;
};
const available = (ids: number[] | null): Promise<Job[]> => call("assistant_rows", { ids });
const invoke = (session: string, name: string, args: object = {}, params: object = {}) =>
  call("agent_tool", { session, name, args, ...params });
// Native calls cannot be recalled. Stop waiting and discard late read results.
function readWhileActive<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    read().then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

const modelFor = (context: TraceContext) =>
  createOpenAICompatible({
    name: "desktop",
    baseURL: "https://desktop.invalid",
    fetch: async (_, init) => {
      const signal = init?.signal;
      signal?.throwIfAborted();
      const core = (window as any).__TAURI__.core;
      const p = JSON.parse(String(init?.body));
      p.trace = { ...context, step: ++context.step };
      const encoder = new TextEncoder();
      let closed = false;
      const body = new ReadableStream({
        start(controller) {
          const abort = () => {
            if (!closed) controller.error(signal?.reason);
            closed = true;
          };
          signal?.addEventListener("abort", abort, { once: true });
          const channel = new core.Channel();
          channel.onmessage = (line: string | null) => {
            if (closed) return;
            if (line === null) {
              closed = true;
              controller.close();
            } else controller.enqueue(encoder.encode(line));
          };
          core
            .invoke("agent_stream", { p, channel })
            .catch((error: unknown) => {
              if (!closed) controller.error(new Error(String(error)));
            })
            .finally(() => signal?.removeEventListener("abort", abort));
        },
        cancel() {
          closed = true;
        },
      });
      return new Response(body, {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  }).chatModel("configured");

// Reserve room for the floating header and tools above the opaque input.
function measureChatInset(property: string) {
  return (element: HTMLElement) => {
    const panel = element.closest("main")!;
    const update = () => panel.style.setProperty(property, `${element.offsetHeight}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element, { box: "border-box" });
    return () => observer.disconnect();
  };
}

const measureHeader = measureChatInset("--chat-header");
const measureComposer = measureChatInset("--chat-composer");
const measureInput = measureChatInset("--chat-input");
type TimedMessage = ModelMessage & { createdAt: string };
const gapBeforeTimestamp = 30 * 60 * 1000;

function normalizeMessages(messages: ModelMessage[]): TimedMessage[] {
  const now = Date.now();
  return messages.map((message, index) => {
    const value = (message as TimedMessage).createdAt;
    const timestamp = value && !Number.isNaN(Date.parse(value))
      ? value
      : new Date(now - (messages.length - index) * 60_000).toISOString();
    return { ...message, createdAt: timestamp };
  });
}

function messageTime(timestamp: string) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

function ChatViewport({ sendCount, streaming, children }: {
  sendCount: number;
  streaming: boolean;
  children: React.ReactNode;
}) {
  const { scrollToEnd } = useMessageScroller();
  const viewport = React.useRef<HTMLDivElement>(null);
  const content = React.useRef<HTMLDivElement>(null);
  const following = React.useRef(true);
  const dragging = React.useRef(false);

  React.useLayoutEffect(() => {
    following.current = true;
    if (sendCount > 0) scrollToEnd();
  }, [sendCount, scrollToEnd]);

  // Tool steps, wrapping and Markdown can resize independently of text deltas.
  // A resize can clamp scrollTop, so only user input should pause following.
  React.useLayoutEffect(() => {
    const pane = viewport.current;
    const list = content.current;
    if (!pane || !list || !sendCount) return;
    const follow = () => {
      if (following.current && pane.clientHeight > 0) scrollToEnd();
    };
    const observer = new ResizeObserver(follow);
    observer.observe(list, { box: "border-box" });
    observer.observe(pane);
    const endDrag = () => { dragging.current = false; };
    window.addEventListener("pointerup", endDrag, true);
    window.addEventListener("pointercancel", endDrag, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("pointerup", endDrag, true);
      window.removeEventListener("pointercancel", endDrag, true);
    };
  }, [sendCount, scrollToEnd]);

  React.useLayoutEffect(() => {
    if (!sendCount || streaming) return;
    const frame = requestAnimationFrame(() => {
      if (following.current) scrollToEnd();
    });
    return () => cancelAnimationFrame(frame);
  }, [streaming, sendCount, scrollToEnd]);

  return (
    <MessageScrollerViewport
      ref={viewport}
      role="log"
      className="scroll-fade-none scroll-pt-(--chat-header) scroll-pb-(--chat-tools) [overflow-anchor:none]"
      onWheel={(event) => {
        if (event.deltaY < 0 && Math.abs(event.deltaY) > Math.abs(event.deltaX))
          following.current = false;
      }}
      onKeyDown={(event) => {
        if (["ArrowUp", "PageUp", "Home"].includes(event.key)) following.current = false;
      }}
      onPointerDown={() => { dragging.current = true; }}
      onScroll={({ currentTarget: pane }) => {
        const gap = pane.scrollHeight - pane.clientHeight - pane.scrollTop;
        if (gap <= 8) following.current = true;
        else if (dragging.current) following.current = false;
      }}
    >
      <MessageScrollerContent
        ref={content}
        className="mx-auto w-full max-w-3xl gap-2 px-5 pt-(--chat-header) pb-(--chat-tools)"
      >
        {children}
      </MessageScrollerContent>
    </MessageScrollerViewport>
  );
}

function LatestMessagesButton({ total }: { total: number }) {
  const { visibleMessageIds } = useMessageScrollerVisibility();
  const lastVisible = visibleMessageIds.at(-1);
  const count = lastVisible === undefined ? total : Math.max(1, total - Number(lastVisible) - 1);
  return (
    <MessageScrollerButton
      variant="default"
      size="default"
      className="static translate-x-0 rounded-full border-transparent bg-(--chat-accent) text-xs font-semibold text-(color:--chat-accent-foreground) tabular-nums hover:bg-(--chat-accent) hover:text-(color:--chat-accent-foreground) hover:brightness-95"
      aria-label={`回到最新消息，下方还有 ${count} 条消息`}
    >
      {count} {count === 1 ? "message" : "messages"}
      <ChevronDown aria-hidden="true" />
    </MessageScrollerButton>
  );
}

export function Assistant({
  open,
  inspect,
  outbox,
}: {
  open: boolean;
  inspect: (id: number) => void;
  outbox: () => void;
}) {
  const [search, filter] = React.useState("");
  const [historyOpen, historyToggle] = React.useState(false);
  const [details, expand] = React.useState(false);
  const [page, show] = React.useState<"results" | "pool" | "plan" | null>(null);
  const [jobs, setJobs] = React.useState<Job[]>([]);

  const [pool, setPool] = React.useState<number[]>([]);
  const panelOpen = React.useRef(open);
  React.useLayoutEffect(() => {
    panelOpen.current = open;
    if (!open) {
      confirmChange.cancel();
      expand(false);
    }
  }, [open]);
  const confirmChange = useConfirmation();
  const [mode, setMode] = React.useState<"browse" | "triage">("browse");
  const [handle, setHandle] = React.useState("results");
  const [hint, setHint] = React.useState("");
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
  const [messages, setMessages] = React.useState<TimedMessage[]>([]);
  const [sendCount, setSendCount] = React.useState(0);
  const [chatToolbar, setChatToolbar] = React.useState<HTMLDivElement | null>(null);
  const [replyIndex, setReplyIndex] = React.useState<number | null>(null);
  // Reserve the next bubble without adding a placeholder to the model history.
  const displayMessages: TimedMessage[] = replyIndex === messages.length
    ? [...messages, { role: "assistant", content: "", createdAt: new Date().toISOString() } as TimedMessage]
    : messages;
  const [reactions, setReactions] = React.useState<Record<number, string>>({});
  function toggleReaction(index: number, emoji: string) {
    const next = { ...reactions };
    if (next[index] === emoji) delete next[index];
    else next[index] = emoji;
    setReactions(next);
    try {
      if (Object.keys(next).length) localStorage.setItem(reactionKey(session), JSON.stringify(next));
      else localStorage.removeItem(reactionKey(session));
    } catch {
      toast.error("表情仅在本次会话中可见，无法保存到本机");
    }
  }
  const [traces, setTraces] = React.useState<Record<number, Invocation[]>>({});
  const [reasoning, setReasoning] = React.useState<Record<number, ReasoningPart[]>>({});
  const [input, type] = React.useState("");
  const [session, setSession] = React.useState("");
  const [sessions, setSessions] = React.useState<Session[]>([]);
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
      ? await invoke(id, "show_results", {
          result_set_id: key,
          include_ignored: !!data.includeIgnored,
        })
      : { rows: [] };
    const restored =
      data.view === "plan"
        ? await invoke(id, "get_plan", { plan_id: data.planId }).catch(() => null)
        : null;
    expand(false);
    historyToggle(false);
    setPlan(restored);
    setHandle(key);
    setIgnored(!!data.includeIgnored);
    setHint("");
    toast.dismiss("operation-notice");
    setInsight("");
    setAggregate(null);
    show(data.view === "plan" && !restored ? null : (data.view ?? null));
    setMode(data.mode === "triage" ? "triage" : "browse");
    setSession(id);
    setMessages(normalizeMessages(data.messages));
    setReactions(id ? readReactions(id) : {});
    setTraces(data.traces ?? {});
    setReasoning({});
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
      setSessions(
        list.map((s: Session) => ({
          ...s,
          title: localStorage.getItem(sessionTitleKey(s.id)) || s.title,
        })),
      );
      if (list.length) await switchSession(list[0].id);
    });
  }, [open]);
  const composer = React.useRef<HTMLTextAreaElement>(null);
  // Older WebKit lacks field-sizing: content. Refit wrapped lines on width changes.
  React.useLayoutEffect(() => {
    const field = composer.current;
    if (!field || CSS.supports("field-sizing", "content")) return;
    let width = field.clientWidth;
    const fit = () => {
      field.style.height = "auto";
      field.style.height = field.scrollHeight + "px";
    };
    fit();
    const observer = new ResizeObserver(() => {
      if (width === field.clientWidth) return;
      width = field.clientWidth;
      fit();
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [input]);

  const [busy, status] = React.useState("");
  const [agent, setAgent] = React.useState<AbortController | null>(null);
  function stopAgent() {
    if (!agent || agent.signal.aborted) return;
    agent.abort();
    confirmChange.cancel();
    setReplyIndex(null);
    setAgent(null);
    composer.current?.focus();
  }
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
    edit((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([id]) => ids.includes(Number(id)))),
    );
    report((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([id]) => ids.includes(Number(id)))),
    );
    setPool(ids);
    setPoolRows((prev) => prev.filter((row) => ids.includes(row.id)));
  }
  React.useEffect(() => {
    if (open && session && !busy)
      refresh(session, handle, includeIgnored).catch((e) => warn(String(e)));
  }, [open]);
  async function prepare(signal: AbortSignal, ids = pool, owner = session) {
    navigate("pool");
    const current = await readWhileActive(signal, () => available(ids));
    const failures: string[] = [];
    let count = 0;
    for (const j of current) {
      if ((drafts[j.id] ?? j.body)?.trim()) continue;
      signal.throwIfAborted();
      status("正在撰写 · " + j.title);
      try {
        const body = await readWhileActive<string>(signal, () =>
          call("ai", { id: j.id, profile: localStorage.profile || "" }),
        );
        signal.throwIfAborted();
        await persistDraft(j.id, body, owner);
        report((old) => ({ ...old, [j.id]: "" }));
        count++;
      } catch (e) {
        signal.throwIfAborted();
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
  function runAgent(action: (signal: AbortSignal) => Promise<void>) {
    return run(async () => {
      const controller = new AbortController();
      setAgent(controller);
      try {
        await action(controller.signal);
      } catch (error) {
        if (!controller.signal.aborted || error !== controller.signal.reason) throw error;
      } finally {
        setAgent(null);
      }
    });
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
      invoke(owner, "show_results", {
        result_set_id: key,
        include_ignored: ignored,
        activate: true,
      }),
    ]);
    setPool(lists.pool);
    setPoolRows(current);
    edit(lists.drafts);
    setJobs(result.rows);
    select([]);
    window.dispatchEvent(new Event("inbox-refresh"));
    return lists.pool as number[];
  }
  async function displayPlan(owner: string, args: any, signal?: AbortSignal) {
    const data = await invoke(owner, "get_plan", args);
    signal?.throwIfAborted();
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
    signal?: AbortSignal,
  ) {
    await writes.current;
    signal?.throwIfAborted();
    const request = crypto.randomUUID();
    if (name === "enrich_jobs")
      args = { ...args, target: { job_ids: args.items.map((e: any) => e.id) } };
    const preview = await invoke(owner, name, args, { request });
    signal?.throwIfAborted();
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
        panelOpen.current && !signal?.aborted ? confirmChange.ask(name, args, preview) : Promise.resolve(false);
      if (!(await (recordConfirm ? recordConfirm(request, count, ask) : ask())))
        return { 状态: "已取消", changed: 0 };
      status("正在保存…");
    }
    signal?.throwIfAborted();
    const result = await invoke(owner, name, args, {
      request,
      commit: true,
      expected: preview.expected,
      operation: preview.operation,
    });
    const text =
      labels[name === "mark_jobs" ? args.status : name] + " · " + result.changed + " 个岗位";
    if (name === "undo_last_operation") {
      toast.dismiss("operation-notice");
    } else {
      toast.success(text, {
        id: "operation-notice",
        duration: 20_000,
        action: {
          label: "撤销",
          onClick: () => manual("undo_last_operation", {}),
        },
      });
    }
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
    toast.dismiss("operation-notice");
    const history: TimedMessage[] = [...messages, { role: "user", content: input.trim(), createdAt: new Date().toISOString() }];
    const turn = history.length - 1;
    const id = session || crypto.randomUUID();
    const title =
      sessions.find((s) => s.id === id)?.title ||
      Array.from(String(history[0].content)).slice(0, 28).join("");
    let view = page;
    let currentMode = mode;
    let key = handle,
      ignored = includeIgnored,
      planId = plan?.plan_id;
    let currentPool = pool;
    const contextIds = { session: id, turn, run_id: crypto.randomUUID(), step: 0 };
    const log = recorder(contextIds, call);
    let snapshot = { ...traces };
    const save = async (messages: TimedMessage[]) => {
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
      signal: AbortSignal,
      name: string,
      args: unknown,
      callId: string,
      cached: boolean,
      execute: () => Promise<T>,
    ) {
      if (signal.aborted) return { 状态: "已取消" };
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
        signal.throwIfAborted();
        output = await execute();
      } catch (e) {
        if (signal.aborted && e === signal.reason) {
          const cancelled = { 状态: "已取消" };
          finish({ status: "cancelled", output: cancelled });
          await end("cancelled", cancelled);
          return cancelled;
        }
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
    setSendCount((count) => count + 1);
    type("");
    runAgent(async (signal) => {
      await save(history);
      const finishRun = await log.begin("run", "assistant", history[turn].content);
      let answer = "";
      const replyCreatedAt = new Date().toISOString();
      try {
        await drive();
      } catch (e) {
        if (signal.aborted && (e === signal.reason || (e instanceof Error && e.name === "AbortError"))) {
          await finishRun("cancelled", answer);
          return;
        }
        await finishRun("error", answer, String(e));
        throw e;
      }
      await finishRun(signal.aborted ? "cancelled" : "ok", answer);
      async function drive() {
        await writes.current;
        const stats = await readWhileActive<{ total: number }>(signal, () => invoke(id, "context"));
        signal.throwIfAborted();
        const context = {
          today: localDate(),
          stats: JSON.stringify(stats),
          current_view: JSON.stringify({
            mode:
              page === "plan"
                ? "plan_review"
                : page === "pool"
                  ? "apply_queue"
                  : page
                    ? mode
                    : "inbox",
            result_set_id: page === "results" ? handle : page === "pool" ? "pool" : null,
            plan_id: page === "plan" ? planId : undefined,
            count: page === "plan" ? plan?.rows.length : page ? visible.length : stats.total,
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
        let resumeRead = false;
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
          signal.throwIfAborted();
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
              batch = await readWhileActive<number[]>(signal, () => call("discover_jobs", args));
              signal.throwIfAborted();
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
              signal.throwIfAborted();
              if (!view) navigate((view = "results"));
              setInsight("");
              setAggregate({ ...data, page: args.page ?? 1 });
              return data;
            }
            const data = await invoke(id, name === "classify_jobs" ? name : "search_jobs", query);
            signal.throwIfAborted();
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
                .map(({ id, title, company, salary, location, status, maybe_expired, activityLabel, collectedMinute, activityMinute }: Job) => ({
                  id,
                  title,
                  company,
                  salary,
                  location,
                  status,
                  maybe_expired,
                  activityLabel,
                  collectedMinute,
                  activityMinute,
                })),
            };
          }
          if (name === "show_results") {
            if (args.mode === "plan_review") {
              const data = await displayPlan(id, { plan_id: args.plan_id }, signal);
              view = "plan";
              planId = data.plan_id;
              setHint(args.highlight_reason || "");
              return { mode: args.mode, total: data.total };
            }
            if (args.mode === "apply_queue") {
              const rows = await available(currentPool);
              signal.throwIfAborted();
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
            signal.throwIfAborted();
            present(data, args.mode);
            setHint(args.highlight_reason || "");
            return { mode: args.mode, total: data.total, result_set_id: key };
          }
          if (name === "refresh_recruiter_activity") {
            if (!/(刷新|更新|补采|重查|重新查|实时|最新)/.test(input) || !/(活跃|在线)/.test(input))
              throw Error("请明确要求刷新招聘者活跃度");
            const { detail, updated } = await refreshRecruiterActivity(args.id);
            signal.throwIfAborted();
            return { id: args.id, updated, activityLabel: detail.activityLabel || "未知",
              activityMinute: localMinute(detail.observedAt) };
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
            signal.throwIfAborted();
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
          if (name === "get_resume") {
            const settings = await readWhileActive<any>(signal, () => call("settings"));
            const resume = String(settings.resume || "").trim();
            resumeRead = true;
            if (!resume) return { 可用: false, 状态: "未保存简历文字" };
            const max = Math.min(args.max_chars ?? 3000, 6000);
            return {
              可用: true,
              文件名: settings.filename || "未命名简历",
              内容: resume.slice(0, max),
              已截断: resume.length > max,
            };
          }
          if (name === "get_plan") {
            const data = await displayPlan(id, args, signal);
            view = "plan";
            planId = data.plan_id;
            return data;
          }
          if (name === "run_readonly_sql" || name === "explore_jobs") {
            const data = await readWhileActive<{
              columns: string[];
              items: unknown[][];
              total: number;
              more: boolean;
            }>(signal, () =>
              name === "explore_jobs" ? call(name, { ...args, session: id }) : invoke(id, name, args),
            );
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
            return prepare(signal, currentPool, id);
          }
          if (name === "create_apply_plan" && !resumeRead)
            throw Error("请先读取简历，再基于候选生成投递计划");
          if (name === "enrich_jobs" && args.items.some((e: any) => !seenDetails.has(e.id)))
            throw Error("请先使用 get_job 核对本轮要提取的岗位");
          if (name === "mark_jobs" && args.status === "ignored" && !ignore)
            throw Error("用户没有要求忽略，请只展示岗位");
          const receipt = await modify(id, name, args, input, log.confirmation(name, callId), signal);
          if (receipt.状态 === "已取消") {
            stopped = true;
            return receipt;
          }
          if (receipt.changed && !signal.aborted) {
            currentPool = await refresh(id, key, ignored);
            if (signal.aborted) return receipt;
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
            } else if (name === "mark_jobs" && args.status === "candidate")
              navigate((view = "pool"));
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
                    name === "discover_jobs" || name === "refresh_recruiter_activity" ||
                    name === "application_plan" || "dry_run" in args;
                  const hit = once ? cached.get(cacheKey) : undefined;
                  const out = chain.then(() =>
                    trace(
                      signal,
                      name,
                      args,
                      toolCallId,
                      !!hit,
                      () => hit ?? execute(name, args, toolCallId),
                    ),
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
          abortSignal: signal,
          tools,
          messages: modelHistory(history, traces, definitions),
          system: renderPrompt(readPrompt(), context) + rules + "\n推荐优先考虑岗位匹配度，同等匹配优先在线、今日、3日内、7日内活跃的招聘者。匹配和活跃等级相同时优先活跃度采集时间 activityMinute 更新的岗位，其次比较岗位首次采集时间 collectedMinute。采集时间不是招聘者最后上线时间。默认不推荐超过7天未活跃的岗位。activityLabel 未知或已过期时说明需核实，不得推断在线。",
          maxRetries: 0,
          stopWhen: stepCountIs(16),
          prepareStep: () => {
            if (stopped) return { activeTools: [], toolChoice: "none" as const };
            return {
              activeTools: Object.keys(tools).filter((n) => n !== "discover_jobs" || canDiscover),
            };
          },
        });

        // Reasoning is display-only. Keep it out of saved messages and tool history.
        const parts: ReasoningPart[] = [];
        const activeParts = new Map<string, number>();
        function closePart(id: string, interrupted = false) {
          const index = activeParts.get(id);
          if (index === undefined) return;
          activeParts.delete(id);
          parts[index] = { ...parts[index], streaming: false, interrupted };
          publishParts();
        }
        function publishParts() {
          const updated = parts.slice();
          setReasoning((previous) => ({ ...previous, [turn]: updated }));
        }
        setReplyIndex(history.length);
        try {
          for await (const event of result.fullStream) {
            if (signal.aborted) break;
            if (event.type === "error") throw event.error;
            if (event.type === "reasoning-delta" && event.text) {
              let index = activeParts.get(event.id);
              if (index === undefined) {
                index = parts.length;
                activeParts.set(event.id, index);
                parts.push({ afterCalls: snapshot[turn]?.length ?? 0, text: "", streaming: true });
              }
              parts[index] = { ...parts[index], text: parts[index].text + event.text };
              publishParts();
            }
            if (event.type === "reasoning-end") closePart(event.id);
            if (event.type === "finish-step") {
              for (const id of activeParts.keys()) closePart(id);
            }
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
              setMessages([...history, { role: "assistant", content: answer, createdAt: replyCreatedAt }]);
            }
          }
          if (answer.includes("<｜｜DSML｜｜")) {
            answer = answer.split("<｜｜DSML｜｜")[0];
            throw Error("模型返回了文本形式的工具调用，未执行该调用");
          }

          if (!answer && !signal.aborted) answer = "请查看本次处理结果。";
        } finally {
          setReplyIndex(null);
          for (const id of activeParts.keys()) closePart(id, true);
          stopped = true;
          confirmChange.cancel();
          await chain;
          const completed: TimedMessage[] = answer
            ? [...history, { role: "assistant", content: answer, createdAt: replyCreatedAt }]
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
        expand(false);
        outbox();
      } else
        warn("已加入待投递 " + done.length + " 条，失败 " + (chosen.length - done.length) + " 条");
    });
  }

  const split = !!(details && page && open);
  const [stacked, setStacked] = React.useState(
    () => window.matchMedia("(max-width: 599px)").matches,
  );
  React.useEffect(() => {
    const media = window.matchMedia("(max-width: 599px)");
    const update = () => setStacked(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const matches = sessions.filter((s) =>
    s.title.toLowerCase().includes(search.trim().toLowerCase()),
  );
  function newChat() {
    filter("");
    run(() => switchSession(""));
  }
  const historyList = (
    <>
      <InputGroup className="mb-1 shrink-0 rounded-full">
        <InputGroupInput
          type="search"
          aria-label="搜索历史会话"
          placeholder="搜索"
          value={search}
          onChange={(e) => filter(e.target.value)}
        />
        <InputGroupAddon>
          <Search />
        </InputGroupAddon>
      </InputGroup>
      <div className="flex items-center justify-between pl-3 pr-1 text-muted-foreground" data-tauri-drag-region>
        <h2 className="text-sm font-medium">历史会话</h2>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="新建会话"
              disabled={!!busy}
              onClick={newChat}
            >
              <Plus />
            </Button>
          </TooltipTrigger>
          <TooltipContent>新建会话</TooltipContent>
        </Tooltip>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-px">
          {!session && !search && (
            <Button variant="secondary" size="lg" className="justify-start rounded-xl px-3" onClick={newChat}>
              新会话
            </Button>
          )}
          {matches.map((s) => (
            <SessionRow
              key={s.id}
              session={s}
              active={s.id === session}
              disabled={!!busy}
              onSelect={() => run(() => switchSession(s.id))}
              onRename={(title) => {
                localStorage.setItem(sessionTitleKey(s.id), title);
                setSessions((prev) =>
                  prev.map((item) => (item.id === s.id ? { ...item, title } : item)),
                );
              }}
              onDelete={() =>
                run(async () => {
                  await writes.current;
                  await call("session_delete", { session: s.id });
                  const rest = sessions.filter((item) => item.id !== s.id);
                  setSessions(rest);
                  localStorage.removeItem(sessionTitleKey(s.id));
                  localStorage.removeItem(reactionKey(s.id));
                  if (s.id === session) {
                    try {
                      await switchSession(rest[0]?.id || "");
                    } catch (e) {
                      await switchSession("");
                      throw e;
                    }
                  }
                })
              }
            />
          ))}
          {!matches.length && search && (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>没有匹配的会话</EmptyTitle>
              </EmptyHeader>
            </Empty>
          )}
        </div>
      </ScrollArea>
    </>
  );
  return (
    <>
      {confirmChange.dialog}
      <aside
        className={cn(
          "hidden w-44 shrink-0 flex-col gap-1 border-r bg-sidebar px-2 py-3 md:w-56 lg:w-64",
          split ? "min-[1100px]:flex" : "min-[600px]:flex",
        )}
        aria-label="历史会话"
        data-tauri-drag-region
      >
        {historyList}
      </aside>
      <Dialog open={historyOpen} onOpenChange={historyToggle}>
        <DialogContent className="flex h-[70vh] flex-col gap-1 pt-12">
          <DialogHeader className="sr-only">
            <DialogTitle>历史会话</DialogTitle>
            <DialogDescription className="sr-only">切换会话</DialogDescription>
          </DialogHeader>
          {historyList}
        </DialogContent>
      </Dialog>
      <ResizablePanelGroup
        orientation={stacked ? "vertical" : "horizontal"}
        className="min-w-0 flex-1"
      >
        <ResizablePanel id="conversation" minSize="40%">
          <main className="chat-panel relative flex h-full min-w-0 flex-col bg-workspace [container-type:size]" aria-label="求职助手">
            <header
              ref={measureHeader}
              data-notification-anchor
              className="pointer-events-none relative z-10 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2 p-3 [&>*]:pointer-events-auto"
              data-tauri-drag-region
            >
              <Button
                className={split ? "min-[1100px]:invisible" : "min-[600px]:invisible"}
                aria-label="历史会话"
                size="icon"
                variant="ghost"
                onClick={() => historyToggle(true)}
              >
                <History />
              </Button>
              <div className="flex flex-col items-center" data-tauri-drag-region>
                <Avatar
                  aria-busy={open && !!agent}
                  className="agent-avatar z-10 size-14 overflow-hidden"
                >
                  <AvatarImage alt="" src="agent.png" className="scale-125 rounded-none" />
                  <AvatarFallback>A</AvatarFallback>
                </Avatar>
                <span className="relative -mt-1 rounded-full bg-secondary px-3 py-1 text-xs font-medium text-secondary-foreground">Applyst</span>
              </div>
              <div className="justify-self-end">
                <AgentSettings count={candidates.length} />
              </div>
            </header>
            {messages.length > 0 && (
              <MessageScrollerProvider key={session} autoScroll defaultScrollPosition="end">
                <MessageScroller className="chat-edges absolute inset-x-0 top-0 bottom-(--chat-input) isolate h-auto">
                  <ChatViewport sendCount={sendCount} streaming={replyIndex !== null}>
                      {displayMessages.map((m, i) => {
                        const user = m.role === "user";
                        const hasTrace = !!(traces[i]?.length || reasoning[i]?.length);
                        const showTime = i === 0 ||
                          Date.parse(m.createdAt) - Date.parse(displayMessages[i - 1].createdAt) > gapBeforeTimestamp;
                        return (
                          <MessageScrollerItem
                            key={i}
                            messageId={String(i)}
                            className={cn(
                              "flex flex-col gap-2 first:mt-auto",
                              i > 0 && !(traces[i - 1]?.length || reasoning[i - 1]?.length) && "mt-4",
                            )}
                          >
                            {showTime && (
                              <time className="my-3 text-center text-sm text-muted-foreground" dateTime={m.createdAt}>
                                {messageTime(m.createdAt)}
                              </time>
                            )}
                            <ChatMessage
                              text={String(m.content)}
                              user={user}
                              reaction={user ? undefined : reactions[i]}
                              onReact={(emoji) => toggleReaction(i, emoji)}
                              streaming={i === replyIndex}
                            />
                            {hasTrace ? (
                              <Trace calls={traces[i]} reasoning={reasoning[i]} />
                            ) : null}
                          </MessageScrollerItem>
                        );
                      })}
                  </ChatViewport>
                  {chatToolbar && createPortal(
                    <LatestMessagesButton total={displayMessages.length} />,
                    chatToolbar,
                  )}
                </MessageScroller>
              </MessageScrollerProvider>
            )}
            <div
              ref={measureComposer}
              className="pointer-events-none relative z-10 mx-auto mt-auto flex w-full max-w-3xl flex-col gap-3 px-4 pt-4 [&>*]:pointer-events-auto"
            >
              {error && (
                <Alert variant="destructive">
                  <AlertDescription className="max-h-24 overflow-auto break-all">
                    {error}
                  </AlertDescription>
                </Alert>
              )}
              {session && (
                <div
                  ref={setChatToolbar}
                  className="pointer-events-none! grid h-8 grid-cols-[minmax(max-content,1fr)_auto_1fr] items-center gap-2 [&>*]:pointer-events-auto"
                >
                  <ButtonGroup aria-label="会话岗位">
                    {(
                      [
                        {
                          key: "results",
                          label: "搜索结果",
                          count: jobs.length,
                          Icon: ListFilter,
                        },
                        {
                          key: "pool",
                          label: "候选",
                          count: candidates.length,
                          Icon: Bookmark,
                        },
                        {
                          key: "plan",
                          label: "排期",
                          count: plan?.rows.length,
                          Icon: CalendarDays,
                        },
                      ] as const
                    ).map(({ key, label, count, Icon }) =>
                      count === undefined ? null : (
                        <Tooltip key={key}>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              size={key === "plan" ? "icon-sm" : "sm"}
                              variant={split && page === key ? "secondary" : "outline"}
                              aria-label={key === "plan" ? label : undefined}
                              aria-expanded={split && page === key}
                              disabled={!!busy}
                              onClick={() => {
                                if (split && page === key) {
                                  expand(false);
                                  return;
                                }
                                if (key === "plan" && plan) {
                                  run(async () => {
                                    await displayPlan(session, { plan_id: plan.plan_id });
                                    expand(true);
                                  });
                                } else {
                                  if (page !== key) navigate(key);
                                  expand(true);
                                }
                              }}
                            >
                              <Icon data-icon={key === "plan" ? undefined : "inline-start"} />
                              {key !== "plan" && (
                                <span className="tabular-nums @max-[370px]:sr-only">
                                  {key === "results" ? "结果" : label}·{count}
                                </span>
                              )}
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>
                            {label} · {count}
                          </TooltipContent>
                        </Tooltip>
                      ),
                    )}
                  </ButtonGroup>
                </div>
              )}
              <form
                ref={measureInput}
                className="shrink-0 bg-workspace pb-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!busy) send();
                }}
              >
                <InputGroup
                  className="chat-composer cursor-text gap-2 overflow-hidden p-[13px]"
                  onClick={(e) => {
                    if (!(e.target as HTMLElement).closest("button")) composer.current?.focus();
                  }}
                >
                  <InputGroupAddon align="inline-start" className="ml-0! self-end p-0 text-foreground">
                    <InputGroupButton
                      size="icon-sm"
                      aria-label="添加附件"
                      disabled
                      className="rounded-full disabled:opacity-100"
                    >
                      <Plus className="size-5" strokeWidth={1.75} />
                    </InputGroupButton>
                  </InputGroupAddon>
                  <InputGroupTextarea
                    ref={composer}
                    rows={1}
                    className="min-h-6 max-h-[clamp(1.5rem,100cqh_-_22rem,40cqh)] min-w-0 overflow-y-auto overscroll-contain p-0 text-[15px] leading-6 md:text-[15px]"
                    aria-label="消息"
                    value={input}
                    onChange={(e) => type(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing &&
                        e.keyCode !== 229
                      ) {
                        e.preventDefault();
                        if (!busy) e.currentTarget.form?.requestSubmit();
                      }
                    }}
                  />
                  <InputGroupAddon align="inline-end" className="mr-0! self-end gap-1 p-0 text-foreground">
                    <InputGroupButton
                      size="icon-sm"
                      aria-label="语音输入"
                      disabled
                      className="rounded-full disabled:opacity-100"
                    >
                      <Mic className="size-5" strokeWidth={1.75} />
                    </InputGroupButton>
                    {agent ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <InputGroupButton
                            type="button"
                            variant="default"
                            size="icon-sm"
                            className="rounded-full"
                            aria-label="停止工作"
                            onClick={stopAgent}
                          >
                            <Square className="size-3.5 fill-current" />
                          </InputGroupButton>
                        </TooltipTrigger>
                        <TooltipContent>停止工作</TooltipContent>
                      </Tooltip>
                    ) : input.trim() && (
                      <InputGroupButton
                        className="rounded-full"
                        aria-label="发送消息"
                        type="submit"
                        variant="default"
                        size="icon-sm"
                        disabled={!!busy}
                      >
                        <ArrowUp className="size-5" />
                      </InputGroupButton>
                    )}
                  </InputGroupAddon>
                </InputGroup>
              </form>
            </div>
          </main>
        </ResizablePanel>
        {split && <ResizableHandle withHandle />}
        {split && (
          <ResizablePanel id="session-jobs" defaultSize="48%" minSize="35%">
            <section
              aria-label="会话岗位"
              className="flex h-full min-w-0 flex-col gap-3 overflow-auto p-3"
            >
              <div className="flex items-center justify-between gap-2" data-tauri-drag-region>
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
                <Button
                  aria-label="关闭会话岗位"
                  title="关闭会话岗位"
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => {
                    expand(false);
                    composer.current?.focus();
                  }}
                >
                  <X />
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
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
                        <Button
                          disabled={!!busy || !selected.length}
                          onClick={() => mark("candidate")}
                        >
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
                        runAgent(async (signal) => {
                          await prepare(signal, selected);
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
                      <Progress
                        className="flex-1"
                        value={(100 * count) / Math.max(aggregate.total, 1)}
                      />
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
                <div className="@container min-h-0 overflow-auto">
                  <Table
                    className="@max-[460px]:block"
                    aria-label={page === "pool" ? "候选岗位" : "搜索结果"}
                  >
                    <TableHeader
                      className={cn("@max-[460px]:block", readOnlyResults && "@max-[460px]:hidden")}
                    >
                      <TableRow>
                        {!readOnlyResults && (
                          <TableHead>
                            <Checkbox
                              aria-label="全选"
                              disabled={!!busy || !selectable.length}
                              checked={
                                selectable.length > 0 &&
                                selectable.every((j) => checkedIds.has(j.id))
                                  ? true
                                  : selectable.some((j) => checkedIds.has(j.id))
                                    ? "indeterminate"
                                    : false
                              }
                              onCheckedChange={(v) => select(v ? selectable.map((j) => j.id) : [])}
                            />
                          </TableHead>
                        )}
                        <TableHead className="@max-[460px]:hidden">
                          {page === "pool" ? "标题" : "岗位 / 公司"}
                        </TableHead>
                        <TableHead className="@max-[460px]:hidden">
                          {page === "pool" ? "薪资" : "城市 / 薪资"}
                        </TableHead>
                        <TableHead className="@max-[460px]:hidden">
                          {page === "pool" ? "打招呼用语" : "经验"}
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="@max-[460px]:block">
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
                          <TableRow
                            className="@max-[460px]:grid @max-[460px]:grid-cols-[auto_minmax(0,1fr)] @max-[460px]:items-center"
                            key={j.id}
                            data-state={checked ? "selected" : undefined}
                          >
                            {!readOnlyResults && (
                              <TableCell>
                                <Checkbox
                                  id={"pick-" + j.id}
                                  aria-label={j.title}
                                  checked={checked}
                                  disabled={!!busy || locked}
                                  onCheckedChange={(v) =>
                                    select(
                                      v
                                        ? [...selected, j.id]
                                        : selected.filter((id) => id !== j.id),
                                    )
                                  }
                                />
                              </TableCell>
                            )}
                            <TableCell className="@max-[460px]:col-start-2 @max-[460px]:min-w-0 @max-[460px]:whitespace-normal @max-[460px]:break-words">
                              <Button
                                className="max-w-44 px-0 @max-[460px]:max-w-full"
                                variant="link"
                                title={j.title}
                                onClick={() => inspect(j.id)}
                              >
                                <span className="truncate">{j.title}</span>
                              </Button>
                              <br />
                              <small>
                                #{j.id} · {j.company} {phase(j.status)}{" "}
                                {j.maybe_expired ? " · 可能失效" : ""}
                                {" · " + recruiter(j)}
                              </small>
                              {page === "pool" && (
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  aria-label="打开原岗位"
                                  title="打开原岗位"
                                  onClick={() =>
                                    call("open", { url: j.url }).catch((e: unknown) =>
                                      warn(String(e)),
                                    )
                                  }
                                >
                                  <ExternalLink />
                                </Button>
                              )}
                            </TableCell>
                            <TableCell className="@max-[460px]:col-start-2 @max-[460px]:pt-0 @max-[460px]:whitespace-normal">
                              {page === "results" && (
                                <>
                                  {j.location} <br className="@max-[460px]:hidden" />
                                </>
                              )}
                              {j.salary || "待补全"}
                            </TableCell>
                            <TableCell className="@max-[460px]:col-start-2 @max-[460px]:pt-0 @max-[460px]:whitespace-normal">
                              {page === "pool" ? (
                                <>
                                  <Textarea
                                    rows={2}
                                    className="min-w-40 max-h-32 @max-[460px]:min-w-0"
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
            </section>
          </ResizablePanel>
        )}
      </ResizablePanelGroup>
    </>
  );
}
