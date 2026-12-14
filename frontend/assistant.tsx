import { AgentSettings, definitions, filters, systemPrompt } from "./agent-settings";
import * as React from "react";
import { createPortal } from "react-dom";
import { streamText, stepCountIs, tool, type ModelMessage } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { z } from "zod";
import { Trace, type Invocation } from "./ai-elements/trace";
import { Textarea } from "./textarea";
import { Conversation, ConversationContent } from "./ai-elements/conversation";
import {
  Message,
  MessageContent,
  MessageResponse,
} from "./ai-elements/message";
import {
  Sparkles,
  ArrowUp,
  PanelRightClose,
  Plus,
  X,
  Trash2,
} from "lucide-react";
import { Button } from "./button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "./table";

type Job = {
  id: number;
  title: string;
  company: string;
  location: string;
  salary: string;
  experience: string;
  description: string;
  status: string;
  ready: boolean;
  body?: string;
};
const call = (op: string, p = {}) =>
  (window as any).__TAURI__.core.invoke("call", { op, p });
const available = (ids: number[] | null, filters?: z.infer<typeof definitions.search_jobs.inputSchema>): Promise<Job[]> =>
  call("assistant_rows", {ids, filters});
const model = createOpenAICompatible({
  name: "desktop",
  baseURL: "https://desktop.invalid",
  fetch: async (_, init) => {
    const core = (window as any).__TAURI__.core;
    const p = JSON.parse(String(init?.body));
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
          .catch((error: unknown) =>
            controller.error(new Error(String(error))),
          );
      },
    });
    return new Response(body, {
      headers: { "Content-Type": "text/event-stream" },
    });
  },
}).chatModel("configured");

function meetsSalary(j: Job, f: z.infer<typeof filters>) {
  const pay = j.salary?.match(
    /^\s*(\d+(?:\.\d+)?)\s*(?:[-~至]\s*\d+(?:\.\d+)?)?\s*k/i,
  );
  return !f.minK || (!!pay && Number(pay[1]) >= f.minK);
}

export function Assistant() {
  const [open, toggle] = React.useState(false);
  const [page, show] = React.useState<"results" | "pool" | null>(null);
  const [jobs, setJobs] = React.useState<Job[]>([]);
  const [results, setResults] = React.useState<number[]>([]);
  const [pool, setPool] = React.useState<number[]>([]);
  const panelOpen = React.useRef(false);
  const [reviewing, review] = React.useState(false);
  const pending = React.useRef<((ids:number[])=>void) | null>(null);
  function resolveReview(ids:number[]) {
    const resolve = pending.current;
    pending.current = null;
    review(false);
    select([]);
    resolve?.(ids);
  }
  const writes = React.useRef(Promise.resolve());
  function persistDraft(id: number, body: string) {
    edit((prev) => ({ ...prev, [id]: body }));
    const save = writes.current.then(() =>
      call("session_draft", { session, id, body }),
    );
    writes.current = save.catch((e) => warn(String(e)));
    return save;
  }
  const [selected, select] = React.useState<number[]>([]);
  const [drafts, edit] = React.useState<Record<number, string>>({});
  const [errors, report] = React.useState<Record<number, string>>({});
  const [messages, setMessages] = React.useState<ModelMessage[]>([]);
  const [traces, setTraces] = React.useState<Record<number, Invocation[]>>({});
  const [input, type] = React.useState("");
  const [session, setSession] = React.useState("");
  const [sessions, setSessions] = React.useState<
    { id: string; title: string }[]
  >([]);
  const initialized = React.useRef(false);
  async function switchSession(id: string) {
    await writes.current;
    const lists = id
      ? await call("session_jobs", { session: id })
      : { pool: [], results: [], drafts: {} };
    const current = await available([...lists.pool,...lists.results]);
    const data = id
      ? await call("session_read", { session: id })
      : { messages: [], traces: {} };
    setSession(id);
    setMessages(data.messages);
    setTraces(data.traces);
    type("");
    setJobs(current);
    setResults(lists.results);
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
  const candidates = jobs.filter((j) => pool.includes(j.id));
  const visible =
    page === "pool" ? candidates : jobs.filter((j) => results.includes(j.id));
  function navigate(next: typeof page) {
    if (pending.current) resolveReview([]);
    show(next);
    select([]);
  }
  const selectable = visible.filter(
    (j) => reviewing || page === "pool" || !pool.includes(j.id),
  );
  const chosen = candidates.filter((j) => selected.includes(j.id));
  async function remember(ids: number[]) {
    await writes.current;
    await call("session_set_jobs", { session, kind: "pool", ids });
    edit((prev) =>
      Object.fromEntries(
        Object.entries(prev).filter(([id]) => ids.includes(Number(id))),
      ),
    );
    report((prev) =>
      Object.fromEntries(
        Object.entries(prev).filter(([id]) => ids.includes(Number(id))),
      ),
    );
    setPool(ids);
  }
  React.useEffect(() => {
    document.body.classList.toggle("chat-open", open);
    if (open)
      available([...pool,...results])
        .then(setJobs)
        .catch((e) => warn(String(e)));
  }, [open]);
  React.useEffect(() => {
    const leave = () => navigate(null);
    const nav = document.querySelector("nav")!;
    nav.addEventListener("click", leave);
    return () => nav.removeEventListener("click", leave);
  }, []);
  async function prepare(ids = pool) {
    if (page !== "pool") navigate("pool");
    const current = await available(ids);
    let failures = 0;
    let count = 0;
    for (const j of current) {
      if ((drafts[j.id] ?? j.body)?.trim()) continue;
      status("正在撰写 · " + j.title);
      try {
        const body = await call("ai", {
          id: j.id,
          profile: localStorage.profile || "",
        });
        await persistDraft(j.id, body);
        report((old) => ({ ...old, [j.id]: "" }));
        count++;
      } catch (e) {
        failures++;
        report((old) => ({ ...old, [j.id]: String(e) }));
      }
    }
    return {
      候选数: current.length,
      失败数: failures,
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
  function send() {
    if (!input.trim()) return;
    const history: ModelMessage[] = [
      ...messages,
      { role: "user", content: input.trim() },
    ];
    const turn = history.length - 1;
    const id = session || crypto.randomUUID();
    const title = Array.from(String(history[0].content)).slice(0, 28).join("");
    let snapshot = { ...traces };
    const save = async (messages: ModelMessage[]) => {
      await call("session_save", {
        session: id,
        title,
        history: { messages, traces: snapshot },
      });
      setSession(id);
      setSessions((prev) => [
        { id, title },
        ...prev.filter((s) => s.id !== id),
      ]);
    };
    async function trace<T extends Record<string, number | string>>(
      name: string,
      args: unknown,
      execute: () => Promise<T>,
    ) {
      const entry = { name, input: args };
      snapshot = { ...snapshot, [turn]: [...(snapshot[turn] ?? []), entry] };
      setTraces(snapshot);
      function finish(result: Partial<Invocation>) {
        snapshot = {
          ...snapshot,
          [turn]: snapshot[turn].map((item) =>
            item === entry ? { ...item, ...result } : item,
          ),
        };
        setTraces(snapshot);
      }
      try {
        const output = await execute();
        finish({ output });
        return output;
      } catch (e) {
        finish({ error: String(e) || "工具执行失败" });
        throw e;
      }
    }
    setMessages(history);
    type("");
    run(async () => {
      await save(history);
      let planning: ReturnType<typeof prepare> | undefined;
      let searched = false;
      async function showJobs(f: z.infer<typeof filters> | null, source?: {query:string; city:string}) {
        if (searched) throw Error("每轮只展示一次搜索结果");
        searched = true;
        const batch = !source ? null : new Set<number>(
          await call("discover_jobs", source),
        );
        const rows = await available(batch ? [...batch] : null, f ?? undefined);
        const ids = rows.filter(j=>!f || meetsSalary(j,f)).map(j=>j.id);
        const extra = await available(pool.filter(id=>!ids.includes(id)));
        await call("session_set_jobs", {session: id, kind: "results", ids});
        setJobs([...rows,...extra.filter(j=>!rows.some(row=>row.id===j.id))]);
        setResults(ids);
        navigate("results");
        const counts: Record<string, number | string> = batch
          ? { 已同步数: batch.size, 可申请数: ids.length, 来源: source?.query || "BOSS 推荐" }
          : { 匹配数: ids.length };
        return counts;
      }
      const result = streamText({
        model,
        messages: history.slice(-15),
        maxRetries: 0,
        stopWhen: stepCountIs(5),
        system: systemPrompt(candidates.length),
        tools: {
          discover_jobs: tool({
            ...definitions.discover_jobs,
            execute: (source) => trace("discover_jobs", source, () => showJobs(null, source)),
          }),
          search_jobs: tool({
            ...definitions.search_jobs,
            execute: async (f) => {
              const ignore = f.action === "ignore" || (!f.action && /忽略/.test(String(history[turn].content)));
              const criteria = ignore && !f.titles.length && f.exclude.length
                ? {...f,titles:f.exclude,exclude:[]} : f;
              const found = await trace("search_jobs", criteria, () => showJobs(criteria));
              if (!ignore || !found.匹配数) return found;
              return trace("ignore_jobs", {待确认数:found.匹配数}, async () => {
                status("等待勾选并提交忽略");
                const ids = await new Promise<number[]>(resolve => {
                  if (!panelOpen.current) return resolve([]);
                  pending.current = resolve;
                  review(true);
                });
                if (!ids.length) return {状态:"已取消", 已忽略数:0, 已核验数:0};
                status("正在核验忽略状态…");
                const changed = await call("ignore_many",{ids});
                let verified:number[] = [];
                await trace("verify_ignored", {提交数:ids.length},async()=>{
                  verified = await call("ignored_ids",{ids});
                  return {已核验数:verified.length,未忽略数:ids.length-verified.length};
                });
                const removed = new Set(verified);
                const remaining = (await call("session_jobs",{session:id})).results.filter((n:number)=>!removed.has(n));
                await call("session_set_jobs",{session:id,kind:"results",ids:remaining});
                setResults(remaining);
                setJobs(prev=>prev.filter(j=>!removed.has(j.id)));
                window.dispatchEvent(new Event("inbox-refresh"));
                return {状态:verified.length===ids.length?"核验通过":"部分未忽略",
                  已忽略数:changed, 已核验数:verified.length, 未忽略数:ids.length-verified.length};
              });
            },
          }),
          application_plan: tool({
            ...definitions.application_plan,
            execute: (args) =>
              trace("application_plan", args, () => (planning ??= prepare())),
          }),
        },
      });
      let answer = "";
      try {
        for await (const event of result.fullStream) {
          if (event.type === "error") throw event.error;
          if (event.type === "text-delta") {
            answer += event.text;
            setMessages([...history, { role: "assistant", content: answer }]);
          }
        }
        if (!answer) answer = "请查看中间页的处理结果。";
      } finally {
        const completed: ModelMessage[] = answer
          ? [...history, { role: "assistant", content: answer }]
          : history;
        setMessages(completed);
        await save(completed);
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
          if (
            !now ||
            now.body !== j.body ||
            now.title !== j.title ||
            now.company !== j.company
          )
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
      setJobs(await available([...pool,...results]));
      select(selected.filter((id) => !done.includes(id)));
      if (done.length === candidates.length) {
        navigate(null);
        document.getElementById("outbox")?.click();
      } else
        warn(
          "已加入待投递 " +
            done.length +
            " 条，失败 " +
            (chosen.length - done.length) +
            " 条",
        );
    });
  }
  if (!open)
    return createPortal(
      <Button
        variant="outline"
        id="chat-trigger"
        title="展开求职助手"
        onClick={() => {panelOpen.current=true; toggle(true);}}
      >
        <Sparkles size={17} />
        求职助手
      </Button>,
      document.getElementById("assistant-toggle")!,
    );
  return (
    <>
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
              if (confirm("删除当前会话及工具记录？"))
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
            onClick={() => { panelOpen.current=false; navigate(null); toggle(false); }}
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
          {(["results", "pool"] as const).map((p) => (
            <Button
              key={p}
              size="sm"
              variant="ghost"
              className="h-full flex-1 rounded-md text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              aria-pressed={page === p}
              disabled={reviewing} onClick={() => navigate(p)}
            >
              {p === "pool"
                ? "候选 · " + candidates.length
                : "搜索结果 · " + results.length}
            </Button>
          ))}
        </div>
        <Conversation key={session} className="chat-log min-h-0">
          <ConversationContent>
            {messages.map((m, i) => (
              <React.Fragment key={i}>
                <Message
                  key={i}
                  from={m.role === "user" ? "user" : "assistant"}
                >
                  <MessageContent className="chat-text break-words leading-relaxed">
                    <MessageResponse
                      isAnimating={
                        !!busy &&
                        i === messages.length - 1 &&
                        m.role === "assistant"
                      }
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
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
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
                {reviewing ? "待忽略岗位" : page === "pool" ? "候选岗位" : "搜索结果"} · {visible.length}
              </strong>
              {reviewing ? (
                <>
                  <Button variant="ghost" onClick={()=>navigate(null)}>取消</Button>
                  <Button disabled={!selected.length} onClick={()=>resolveReview(selected)}>
                    提交忽略 · {selected.length}
                  </Button>
                </>
              ) : page === "pool" ? (
                <>
                  <span>已选 {chosen.length}</span>
                  <Button
                    variant="ghost"
                    disabled={!!busy || !chosen.length}
                    onClick={() =>
                      run(async () => {
                        await remember(
                          pool.filter((id) => !selected.includes(id)),
                        );
                        select([]);
                      })
                    }
                  >
                    移出候选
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
              ) : (
                <Button
                  disabled={!selected.length || !!busy}
                  onClick={() =>
                    run(async () => {
                      await remember([...new Set([...pool, ...selected])]);
                      navigate("pool");
                    })
                  }
                >
                  确认加入候选 · {selected.length}
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon-sm"
                title="返回收件箱"
                onClick={() => navigate(null)}
              >
                <X size={17} />
              </Button>
            </div>
            <div
              className={
                page === "pool" ? "list-card candidate-list" : "agent-scroll"
              }
            >
              <Table aria-label={page === "pool" ? "候选岗位" : "搜索结果"}>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <input
                        type="checkbox"
                        aria-label="全选"
                        disabled={(!!busy && !reviewing) || !selectable.length}
                        checked={
                          !!selectable.length &&
                          selectable.every((j) => selected.includes(j.id))
                        }
                        ref={(node) => {
                          if (node)
                            node.indeterminate =
                              !node.checked &&
                              selectable.some((j) => selected.includes(j.id));
                        }}
                        onChange={(e) =>
                          select(
                            e.target.checked ? selectable.map((j) => j.id) : [],
                          )
                        }
                      />
                    </TableHead>
                    <TableHead>
                      {page === "pool" ? "标题" : "岗位 / 公司"}
                    </TableHead>
                    <TableHead>
                      {page === "pool" ? "薪资" : "城市 / 薪资"}
                    </TableHead>
                    <TableHead>
                      {page === "pool" ? "打招呼用语" : "经验"}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {!visible.length && (
                    <TableRow>
                      <TableCell colSpan={4}>
                        {page === "pool"
                          ? "暂无候选岗位"
                          : "暂无匹配岗位，可调整搜索条件"}
                      </TableCell>
                    </TableRow>
                  )}
                  {visible.map((j) => {
                    const locked = !reviewing && page === "results" && pool.includes(j.id);
                    const checked = locked || selected.includes(j.id);
                    return (
                      <TableRow
                        key={j.id}
                        data-state={checked ? "selected" : undefined}
                      >
                        <TableCell>
                          <input
                            type="checkbox"
                            id={"pick-" + j.id}
                            aria-label={j.title}
                            checked={checked}
                            disabled={(!!busy && !reviewing) || locked}
                            onChange={(e) =>
                              select(
                                e.target.checked
                                  ? [...selected, j.id]
                                  : selected.filter((id) => id !== j.id),
                              )
                            }
                          />
                        </TableCell>
                        <TableCell>
                          <a
                            href={"#job-" + j.id}
                            className="candidate-title"
                            title={j.title}
                            onClick={(e) => {
                              e.preventDefault();
                              (window as any)
                                .openJob(j)
                                .catch((e: unknown) => warn(String(e)));
                            }}
                          >
                            {j.title}
                          </a>
                          {page === "results" && (
                            <>
                              <br />
                              <small>{j.company}</small>
                            </>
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
                                onChange={(e) =>
                                  persistDraft(j.id, e.target.value)
                                }
                              />
                              {errors[j.id] && (
                                <small role="alert">{errors[j.id]}</small>
                              )}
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
          </section>,
          document.querySelector("main")!,
        )}
    </>
  );
}
