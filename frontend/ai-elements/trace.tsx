import {
  Trace as Activity,
  TraceLine,
  TraceDescription,
  TraceTitle,
  TraceCollapsible,
  TraceCollapsibleTrigger,
  TraceCollapsibleContent,
} from "@/components/ui/trace";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import { LoaderCircle, Check, CircleAlert, CircleSlash, Dot } from "lucide-react";
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtHeader,
  ChainOfThoughtStep,
} from "./chain-of-thought";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "./reasoning";

export type Invocation = {
  name: string;
  kind?: "tool" | "model";
  step?: number;
  httpStatus?: number;
  input?: unknown;
  callId?: string;
  status?: string;
  durationMs?: number;
  cached?: boolean | number;
  output?: Record<string, any>;
  error?: string;
};

export type ReasoningPart = {
  afterCalls: number;
  text: string;
  streaming: boolean;
  interrupted?: boolean;
};

function ReasoningBlock({ part }: { part: ReasoningPart }) {
  return (
    <Reasoning isStreaming={part.streaming} defaultOpen={false} className="mb-0 min-w-0">
      <ReasoningTrigger
        className="w-fit"
        icon={part.interrupted ? CircleAlert : undefined}
        getThinkingMessage={(streaming) =>
          streaming ? "正在推理…" : part.interrupted ? "推理已中断" : "已完成推理"
        }
      />
      <ReasoningContent className="mt-2 max-h-64 overflow-auto wrap-anywhere">
        {part.text}
      </ReasoningContent>
    </Reasoning>
  );
}

function failed(item: Invocation) {
  return (
    item.status === "interrupted" ||
    item.status === "error" ||
    !!item.error ||
    !!item.output?.失败数
  );
}

function running(item: Invocation) {
  return !failed(item) && !item.output && (!item.status || item.status === "running");
}

export function Trace({
  calls = [],
  reasoning = [],
}: {
  calls?: Invocation[];
  reasoning?: ReasoningPart[];
}) {
  if (!calls.length)
    return reasoning.map((part, index) => <ReasoningBlock key={index} part={part} />);
  const errors = calls.filter(failed).length;
  const active = calls.some(running) || reasoning.some((part) => part.streaming);
  const cancelled = calls.some((call) => call.status === "cancelled");
  const interrupted = reasoning.some((part) => part.interrupted);
  const statusIcon = active ? LoaderCircle : errors || interrupted ? CircleAlert : cancelled ? CircleSlash : undefined;
  const steps = calls.map((call, index) => {
    const { name, input, output, error, status, cached, durationMs } = call;
    const model = call.kind === "model";
    const isFailed = failed(call);
    const Icon = isFailed
      ? CircleAlert
      : running(call)
        ? LoaderCircle
        : status === "cancelled"
          ? CircleSlash
          : Check;
    const summary =
      status === "interrupted"
        ? "已中断"
        : status === "cancelled"
          ? "已取消"
          : error || status === "error"
            ? "失败"
            : !output
              ? "执行中"
              : name === "explore_jobs"
                ? "第 " + output.页码 + " 页"
                : name === "review_jobs"
                  ? output.状态
                  : name === "discover_jobs" && output.已同步数 != null
                    ? "已同步 " + output.已同步数 + " · 可申请 " + output.可申请数
                    : name === "discover_jobs"
                      ? "读取 " + output.读取数 + " · 匹配 " + output.匹配数
                      : name === "verify_ignored"
                        ? "已核验 " + output.已核验数 + " · 未忽略 " + output.未忽略数
                        : name === "ignore_jobs"
                          ? output.状态 === "已取消"
                            ? "已取消"
                            : "已忽略 " + output.已忽略数 + " 个岗位"
                          : name === "search_jobs" || name === "classify_jobs"
                            ? "匹配 " + (output.total ?? output.匹配数) + " 个岗位"
                            : name !== "application_plan"
                              ? (output.状态 ??
                                (output.total != null ? "共 " + output.total + " 条" : "已完成"))
                              : "生成 " +
                                output.新生成 +
                                " 条" +
                                (output.失败数 ? " · 失败 " + output.失败数 : "");
    const line = (
      <TraceLine
        status={isFailed ? "error" : running(call) ? "running" : undefined}
        className="flex-wrap"
      >
        <TraceTitle className="min-w-0 wrap-anywhere">
          {model ? "模型 API" + (call.httpStatus ? " · HTTP " + call.httpStatus : " · 失败") : name}
        </TraceTitle>
        <TraceDescription className="min-w-0 shrink wrap-anywhere">
          {cached ? "缓存 · " : ""}
          {model ? name + (call.step ? " · 第 " + call.step + " 次请求" : "") : summary}
          {durationMs != null ? " · " + durationMs + " ms" : ""}
        </TraceDescription>
      </TraceLine>
    );
    return (
      <ChainOfThoughtStep
        key={"tool-" + index}
        icon={Icon}
        iconClassName={running(call) ? "animate-spin" : undefined}
        status={running(call) ? "active" : "complete"}
        label={
          <TraceCollapsible>
            <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
            <TraceCollapsibleContent>
              <CodeBlock size="sm">
                <CodeBlockContent wrap className="max-h-64">
                  {model ? error || "模型服务未返回错误详情" : "参数\n" +
                    JSON.stringify(input, null, 2) +
                    (error
                      ? "\n错误\n" + error
                      : output
                        ? "\n结果\n" + JSON.stringify(output, null, 2)
                        : "")}
                </CodeBlockContent>
              </CodeBlock>
            </TraceCollapsibleContent>
          </TraceCollapsible>
        }
      />
    );
  });
  reasoning.forEach((part, index) => {
    steps.splice(
      part.afterCalls + index,
      0,
      <ChainOfThoughtStep
        key={"reasoning-" + index}
        icon={Dot}
        iconClassName={part.streaming ? "animate-pulse" : undefined}
        status={part.streaming ? "active" : "complete"}
        label={<ReasoningBlock part={part} />}
      />,
    );
  });
  return (
    <ChainOfThought className="max-w-full min-w-0" defaultOpen={active}>
      <ChainOfThoughtHeader
        className="w-fit"
        icon={statusIcon}
        iconClassName={active ? "animate-spin" : undefined}
      >
        {active ? "处理中 · " : errors || interrupted || cancelled ? "共 " : "已完成 "}{calls.length} 步
        {errors ? " · " + errors + " 步异常" : interrupted ? " · 推理中断" : cancelled ? " · 已取消" : ""}
      </ChainOfThoughtHeader>
      <ChainOfThoughtContent>
        <Activity className="gap-3">{steps}</Activity>
      </ChainOfThoughtContent>
    </ChainOfThought>
  );
}
