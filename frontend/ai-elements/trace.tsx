import * as React from "react";
import { ChevronRight, LoaderCircle, Check, CircleAlert } from "lucide-react";

export type Invocation = {
  name: string;
  input: unknown;
  callId?: string;
  status?: string;
  durationMs?: number;
  cached?: boolean | number;
  output?: Record<string, any>;
  error?: string;
};

export function Trace({ calls }: { calls: Invocation[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {calls.map(({ name, input, output, error, status, cached, durationMs }, index) => {
        const failed = status === "interrupted" || error || output?.失败数;
        const Icon = failed ? CircleAlert : output ? Check : LoaderCircle;
        const summary =
          status === "interrupted"
            ? "已中断"
            : error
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
                                : "生成 " + output.新生成 + " 条" + (failed ? " · 失败 " + failed : "");
        return (
          <details key={index} className="group text-xs text-muted-foreground">
            <summary className="flex cursor-pointer list-none items-center gap-2 py-1 hover:text-foreground">
              <Icon size={14} className={failed ? "text-destructive" : output ? "" : "animate-spin"} />
              <span className="font-mono">{name}</span>
              <span className="ml-auto">
                {cached ? "缓存 · " : ""}
                {summary}
                {durationMs != null ? " · " + durationMs + " ms" : ""}
              </span>
              <ChevronRight size={14} className="group-open:rotate-90" />
            </summary>
            <div className="mt-2 whitespace-pre-wrap break-all rounded-md bg-muted p-3 font-mono leading-5 text-foreground">
              {"参数\n" + JSON.stringify(input, null, 2)}
              {error ? "\n错误\n" + error : output && "\n结果\n" + JSON.stringify(output, null, 2)}
            </div>
          </details>
        );
      })}
    </div>
  );
}
