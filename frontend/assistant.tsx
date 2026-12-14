import * as React from "react";
import { createPortal } from "react-dom";
import { generateText, stepCountIs, tool, type ModelMessage } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { z } from "zod";
import { StickToBottom } from "use-stick-to-bottom";
import { Sparkles, ArrowUp, PanelRightClose, X, Trash2 } from "lucide-react";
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
const available = async (): Promise<Job[]> =>
  (await call("list")).filter((j: Job) => ["new", "draft"].includes(j.status));
const model = createOpenAICompatible({
  name: "desktop",
  baseURL: "https://desktop.invalid",
  fetch: async (_, init) =>
    Response.json(await call("agent_chat", JSON.parse(String(init?.body)))),
}).chatModel("configured");

const filters = z.object({
  titles: z.array(z.string()).describe("岗位名称关键词，任一匹配"),
  cities: z.array(z.string()),
  keywords: z.array(z.string()).describe("岗位、公司、经验、JD 中必须全部包含"),
  exclude: z.array(z.string()),
  minK: z.number().nullable().describe("最低月薪下限，单位千元，无要求为 null"),
});
function matches(j: Job, f: z.infer<typeof filters>) {
  const has = (s: string, k: string) =>
    (s || "").toLowerCase().includes(k.toLowerCase());
  const any = (s: string, keys: string[]) =>
    !keys.length || keys.some((k) => has(s, k));
  const all = [
    j.title,
    j.company,
    j.experience,
    j.description,
    j.location,
  ].join(" ");
  const pay = j.salary?.match(
    /^\s*(\d+(?:\.\d+)?)\s*(?:[-~至]\s*\d+(?:\.\d+)?)?\s*k/i,
  );
  return (
    any(j.title, f.titles) &&
    any(j.location, f.cities) &&
    f.keywords.every((k) => has(all, k)) &&
    !f.exclude.some((k) => has(all, k)) &&
    (!f.minK || (!!pay && Number(pay[1]) >= f.minK))
  );
}

export function Assistant() {
  const [open, toggle] = React.useState(false);
  const [page, show] = React.useState<"results" | "pool" | null>(null);
  const [jobs, setJobs] = React.useState<Job[]>([]);
  const [results, setResults] = React.useState<number[]>([]);
  const [pool, setPool] = React.useState<number[]>(() =>
    JSON.parse(localStorage.offerCandidates || "[]"),
  );
  const [selected, select] = React.useState<number[]>([]);
  const [drafts, edit] = React.useState<Record<number, string>>({});
  const [errors, report] = React.useState<Record<number, string>>({});
  const [messages, setMessages] = React.useState<ModelMessage[]>([]);
  const [input, type] = React.useState("");
  const [busy, status] = React.useState("");
  const [error, warn] = React.useState("");
  const candidates = jobs.filter((j) => pool.includes(j.id));
  const visible =
    page === "pool" ? candidates : jobs.filter((j) => results.includes(j.id));
  function navigate(next: typeof page) {
    show(next);
    select([]);
  }
  function remember(ids: number[]) {
    localStorage.offerCandidates = JSON.stringify(ids);
    setPool(ids);
  }
  React.useEffect(() => {
    document.body.classList.toggle("chat-open", open);
    if (open)
      available()
        .then(setJobs)
        .catch((e) => warn(String(e)));
  }, [open]);
  React.useEffect(() => {
    const leave = () => navigate(null);
    const nav = document.querySelector("nav")!;
    nav.addEventListener("click", leave);
    return () => nav.removeEventListener("click", leave);
  }, []);
  async function prepare() {
    navigate("pool");
    const current = (await available()).filter((j) => pool.includes(j.id));
    let count = 0;
    for (const j of current) {
      if ((drafts[j.id] ?? j.body)?.trim()) continue;
      status("正在撰写 · " + j.title);
      try {
        const body = await call("ai", {
          id: j.id,
          profile: localStorage.profile || "",
        });
        edit((old) => ({ ...old, [j.id]: body }));
        report((old) => ({ ...old, [j.id]: "" }));
        count++;
      } catch (e) {
        report((old) => ({ ...old, [j.id]: String(e) }));
      }
    }
    return {
      候选数: current.length,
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
    setMessages(history);
    type("");
    run(async () => {
      let planning: ReturnType<typeof prepare> | undefined;
      const result = await generateText({
        model,
        messages: history.slice(-15),
        maxRetries: 0,
        stopWhen: stepCountIs(5),
        system:
          "你是求职助手，简短中文纯文本回答。查岗位调用 search_jobs，条件用短词，无限制传空数组。用户在结果页手动勾选确认候选。仅用户明确要求为已确认候选写文案或制定计划时调用 application_plan，处理全部候选。只能预览，不能授权、发送或代替确认。当前候选数 " +
          candidates.length,
        tools: {
          search_jobs: tool({
            description: "筛选本地可申请岗位",
            inputSchema: filters,
            execute: async (f) => {
              const rows = await available();
              const found = rows.filter((j) => matches(j, f));
              setJobs(rows);
              setResults(found.map((j) => j.id));
              navigate("results");
              return { 匹配数: found.length };
            },
          }),
          application_plan: tool({
            description: "为全部已确认候选补写空白文案",
            inputSchema: z.object({}),
            execute: async () => (planning ??= prepare()),
          }),
        },
      });
      setMessages([
        ...history,
        {
          role: "assistant",
          content: result.text || "请查看中间页的处理结果。",
        },
      ]);
    });
  }
  function queue() {
    run(async () => {
      const fresh = await available();
      const done: number[] = [];
      for (const j of candidates) {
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
      remember(pool.filter((id) => !done.includes(id)));
      setJobs(await available());
      if (done.length === candidates.length) {
        navigate(null);
        document.getElementById("outbox")?.click();
      } else warn("已加入待投递 " + done.length + " 条，请检查剩余候选");
    });
  }
  if (!open)
    return createPortal(
      <Button
        id="chat-trigger"
        title="展开求职助手"
        onClick={() => toggle(true)}
      >
        <Sparkles size={17} />
        求职助手
      </Button>, document.getElementById("assistant-toggle")!
    );
  return (
    <>
      <aside className="chat-panel" aria-label="求职助手">
        <div className="chat-bar">
          <Sparkles size={17} />
          <strong>求职助手</strong>
          <Button
            title="清空对话"
            disabled={!!busy}
            onClick={() => {
              setMessages([]);
              warn("");
            }}
          >
            <Trash2 size={16} />
          </Button>
          <Button title="收起助手" onClick={() => toggle(false)}>
            <PanelRightClose size={17} />
          </Button>
        </div>
        <div className="chat-bar">
          {(["results", "pool"] as const).map((p) => (
            <Button
              key={p}
              aria-pressed={page === p}
              onClick={() => navigate(p)}
            >
              {p === "pool"
                ? "候选 · " + candidates.length
                : "搜索结果 · " + results.length}
            </Button>
          ))}
        </div>
        {/* Adapted from Vercel AI Elements Conversation and ConversationContent (Apache-2.0). */}
        <StickToBottom
          className="chat-log"
          initial="smooth"
          resize="smooth"
          role="log"
        >
          <StickToBottom.Content>
            {!messages.length && (
              <>
                <h3>想找什么岗位？</h3>
                {[
                  "找上海的前端岗位，月薪 20K 起",
                  "为全部候选起草打招呼文案",
                ].map((s) => (
                  <Button key={s} onClick={() => type(s)}>
                    {s}
                  </Button>
                ))}
              </>
            )}
            {messages.map((m, i) => (
              <p key={i} className={m.role}>
                {String(m.content)}
              </p>
            ))}
          </StickToBottom.Content>
        </StickToBottom>
        {error && <div role="alert">{error}</div>}
        {busy && <span role="status">{busy}</span>}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <textarea
            aria-label="消息"
            placeholder="输入岗位要求…"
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
                {page === "pool" ? "候选岗位" : "搜索结果"} · {visible.length}
              </strong>
              {page === "pool" ? (
                <>
                  <Button
                    disabled={!!busy || !visible.length}
                    onClick={() =>
                      run(async () => {
                        await prepare();
                      })
                    }
                  >
                    补写文案
                  </Button>
                  <Button disabled={!!busy || !visible.length} onClick={queue}>
                    加入待投递（仅文字）
                  </Button>
                </>
              ) : (
                <Button
                  disabled={!selected.length || !!busy}
                  onClick={() => {
                    remember([...new Set([...pool, ...selected])]);
                    navigate("pool");
                  }}
                >
                  确认加入候选 · {selected.length}
                </Button>
              )}
              <Button title="返回收件箱" onClick={() => navigate(null)}>
                <X size={17} />
              </Button>
            </div>
            {!visible.length ? (
              <p>
                {page === "pool"
                  ? "暂无候选岗位"
                  : "暂无匹配岗位，可调整搜索条件"}
              </p>
            ) : (
              <div className="agent-scroll">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        {page === "results" && (
                          <input
                            type="checkbox"
                            aria-label="全选"
                            checked={visible.every(
                              (j) =>
                                selected.includes(j.id) || pool.includes(j.id),
                            )}
                            onChange={(e) =>
                              select(
                                e.target.checked
                                  ? visible
                                      .map((j) => j.id)
                                      .filter((id) => !pool.includes(id))
                                  : [],
                              )
                            }
                          />
                        )}
                      </TableHead>
                      <TableHead>岗位 / 公司</TableHead>
                      <TableHead>城市 / 薪资</TableHead>
                      <TableHead>
                        {page === "pool" ? "打招呼文案" : "经验"}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visible.map((j) => (
                      <TableRow key={j.id}>
                        <TableCell>
                          {page === "pool" ? (
                            <Button
                              disabled={!!busy}
                              title="移出候选"
                              onClick={() =>
                                remember(pool.filter((id) => id !== j.id))
                              }
                            >
                              <X size={15} />
                            </Button>
                          ) : (
                            <input
                              type="checkbox"
                              aria-label={j.title}
                              checked={
                                selected.includes(j.id) || pool.includes(j.id)
                              }
                              disabled={pool.includes(j.id)}
                              onChange={(e) =>
                                select(
                                  e.target.checked
                                    ? [...selected, j.id]
                                    : selected.filter((id) => id !== j.id),
                                )
                              }
                            />
                          )}
                        </TableCell>
                        <TableCell title={j.description}>
                          {j.title}
                          <br />
                          <small>{j.company}</small>
                        </TableCell>
                        <TableCell>
                          {j.location}
                          <br />
                          {j.salary}
                        </TableCell>
                        <TableCell>
                          {page === "pool" ? (
                            <>
                              <textarea
                                disabled={!!busy}
                                aria-label={j.title + "文案"}
                                value={drafts[j.id] ?? j.body ?? ""}
                                onChange={(e) =>
                                  edit({ ...drafts, [j.id]: e.target.value })
                                }
                              />
                              <small role="alert">{errors[j.id]}</small>
                            </>
                          ) : (
                            j.experience
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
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
