import type { ModelMessage } from "ai";
import type { Invocation } from "./ai-elements/trace";

// Previous calls are evidence only. SQL, notes, drafts, JD text and local diagnostics stay out of replay.
export function modelHistory(
  messages: ModelMessage[],
  traces: Record<number, Invocation[]>,
  definitions: typeof import("./tool-definitions").definitions,
): ModelMessage[] {
  const start = Math.max(0, messages.length - 15);
  const history: ModelMessage[] = [];
  let previous = -1;
  for (let i = messages.length - 2; i >= start; i--) {
    if (messages[i].role === "user" && traces[i]?.length) {
      previous = i;
      break;
    }
  }
  for (let i = start; i < messages.length; i++) {
    const message = messages[i];
    history.push(
      message.role === "assistant"
        ? { ...message, content: String(message.content).split("<｜｜DSML｜｜")[0] }
        : message,
    );
    if (i !== previous) continue;
    let budget = 4000;
    for (const [index, item] of traces[i].slice(-6).entries()) {
      if (!item.output || item.error || item.status === "interrupted") continue;
      if (
        ![
          "search_jobs",
          "classify_jobs",
          "aggregate_jobs",
          "discover_jobs",
          "get_plan",
          "show_results",
        ].includes(item.name)
      )
        continue;
      const parsed = definitions[item.name as keyof typeof definitions].inputSchema.safeParse(
        item.input,
      );
      if (!parsed.success) continue;
      const summary: Record<string, string | number> = {};
      for (const key of [
        "result_set_id",
        "total",
        "examined",
        "excluded",
        "plan_id",
        "mode",
        "group_by",
        "可申请数",
        "已同步数",
      ]) {
        const value = item.output[key];
        if (typeof value === "string" || typeof value === "number") summary[key] = value;
      }
      if (!Object.keys(summary).length) continue;
      const size = JSON.stringify([parsed.data, summary]).length;
      if (size > budget) continue;
      budget -= size;
      const toolCallId = item.callId || "prior_" + i + "_" + index;
      const toolName = item.name;
      history.push(
        {
          role: "assistant",
          content: [{ type: "tool-call", toolCallId, toolName, input: parsed.data }],
        },
        {
          role: "tool",
          content: [
            { type: "tool-result", toolCallId, toolName, output: { type: "json", value: summary } },
          ],
        },
      );
    }
  }
  return history;
}

export type TraceContext = { session: string; turn: number; run_id: string; step: number };
export type ConfirmTrace = (
  request: string,
  count: number,
  ask: () => Promise<boolean>,
) => Promise<boolean>;

export function recorder(context: TraceContext, call: (op: string, p: object) => Promise<any>) {
  async function begin(
    kind: "run" | "tool" | "confirmation",
    name: string,
    input: unknown,
    callId?: string,
    cached = false,
  ) {
    const id = await call("trace_start", { ...context, kind, name, input, call_id: callId, cached });
    return (status: string, output?: unknown, error?: string) =>
      call("trace_finish", { ...context, id, status, output, error });
  }
  function confirmation(name: string, callId: string): ConfirmTrace {
    return async (request, count, ask) => {
      const end = await begin("confirmation", name, { request, count }, callId);
      let accepted: boolean;
      try {
        accepted = await ask();
      } catch (e) {
        await end("error", undefined, String(e));
        throw e;
      }
      await end(accepted ? "ok" : "cancelled", { accepted });
      return accepted;
    };
  }
  return { begin, confirmation };
}
