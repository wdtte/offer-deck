import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from "@/components/ui/alert-dialog";

export const labels: Record<string, string> = {
  ignored: "忽略",
  candidate: "加入候选",
  new: "恢复 / 移出候选",
  applied: "手动标记已投",
  replied: "标记已回复",
  rejected: "标记已拒绝",
  mark_jobs: "变更状态",
  add_note: "设置备注",
  tag_jobs: "添加标签",
  enrich_jobs: "保存提取信息",
  create_apply_plan: "生成投递计划",
  update_plan_item: "调整计划",
  undo_last_operation: "撤销操作",
  pending: "待完成",
  done: "已完成",
  removed: "已移出",
  planned: "已排期",
  sent: "已投递",
  contacted: "已沟通",
  draft: "草稿",
  queued: "待投递",
  sending: "投递中",
  review: "待核实",
  cancelled: "已取消",
  failed: "执行失败",
};
export const phase = (s: string) =>
  (
    ({
      new: "待处理",
      ignored: "已忽略",
      candidate: "候选",
      applied: "手动已投",
      replied: "已回复",
      rejected: "已拒绝",
    }) as Record<string, string>
  )[s] ||
  labels[s] ||
  s;

export type PlanRow = {
  id: number;
  title: string;
  company: string;
  salary: string;
  scheduled_date: string;
  greeting?: string;
  attach?: boolean;
  priority: number;
  status: string;
  item_id: number;
};
export type Plan = {
  plan_id: string;
  reason: string;
  rows: PlanRow[];
  daily: number;
  weekly: number;
  start_date: string;
  end_date: string;
};
type Proposal = { name: string; args: any; preview: any; resolve: (yes: boolean) => void };
export function useConfirmation() {
  const [proposal, set] = React.useState<Proposal | null>(null);
  const pending = React.useRef<Proposal | null>(null);
  function finish(yes: boolean) {
    pending.current?.resolve(yes);
    pending.current = null;
    set(null);
  }
  function ask(name: string, args: any, preview: any) {
    if (pending.current) throw Error("请先完成当前确认");
    return new Promise<boolean>((resolve) => {
      pending.current = { name, args, preview, resolve };
      set(pending.current);
    });
  }
  return {
    ask,
    cancel: () => finish(false),
    dialog: proposal ? <Confirmation {...proposal} resolve={finish} /> : null,
  };
}
function Confirmation({ name, args, preview, resolve }: Proposal) {
  const action = labels[name === "mark_jobs" ? args.status : name];
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) resolve(false);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {action} · {preview.changed} 个岗位
          </AlertDialogTitle>
          <AlertDialogDescription>
            {name === "create_apply_plan" ? "核对排期、招呼和简历截图。确认仅保存计划，执行需另行授权" :
              name === "mark_jobs" && args.status === "candidate" ? "以下岗位尚未加入候选，确认后保存到当前会话" :
              "仅修改本机数据，不会发送消息"}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <section className="max-h-[55vh] overflow-auto text-sm">
          <p>{args.reason || "撤销上一次" + labels[preview.action]}</p>
          {args.note && <p>{args.note}</p>}
          {args.tags && <p>{args.tags.join(" / ")}</p>}
          {name === "create_apply_plan" && (
            <p>
              {args.start_date} 至 {args.end_date} · 每天最多 {args.daily} 个 · 每周最多{" "}
              {args.weekly ?? args.daily * 7} 个
            </p>
          )}
          {preview.rows.map((r: any) => {
            const item = r.items.find(
              (v: any) => v.plan === preview.plan_id || v.id === args.item_id,
            );
            const e = args.items?.find((v: any) => v.id === r.id);
            return (
              <article key={r.id} className="border-b py-3">
                {item && name === "create_apply_plan" && (
                  <div className="whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                    {item.greeting || "平台默认招呼"} · {item.attach ? "附简历截图" : "无附件"}
                  </div>
                )}
                {item && (
                  <strong>
                    {item.date} · #{item.priority} · {phase(item.status)}　
                  </strong>
                )}
                {r.title} · {r.company}{" "}
                <small>
                  #{r.id} {r.from !== r.to && phase(r.from) + " → " + phase(r.to)}
                </small>
                {e && (
                  <p>
                    {e.tech_tags.join(" / ")} · {e.seniority} · {e.summary}
                    <br />
                    原文 · {e.evidence}
                  </p>
                )}
              </article>
            );
          })}
        </section>
        <AlertDialogFooter>
          <Button variant="outline" onClick={() => resolve(false)}>
            取消
          </Button>
          <Button onClick={() => resolve(true)}>
            {action} · {preview.changed}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function PlanTable({
  plan,
  update,
  busy,
}: {
  plan: Plan;
  update: (args: object) => void;
  busy: boolean;
}) {
  return (
    <div className="overflow-auto">
      <p className="pb-3 text-sm">
        {plan.reason} · 每天最多 {plan.daily} 个，每周最多 {plan.weekly} 个
      </p>
      {plan.rows.map((r) => (
        <article
          key={r.item_id}
          className="flex flex-wrap items-center gap-2 border-b py-3 text-sm"
        >
          <div className="min-w-32 flex-1">
            #{r.priority} {r.title}
            <br />
            <small>
              {r.company} · {r.salary}
            </small>
            <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground">
              {r.greeting || "平台默认招呼"} · {r.attach ? "附简历截图" : "无附件"}
            </p>
          </div>
          <Input
            className="w-36"
            type="date"
            disabled={busy || r.status === "removed"}
            value={r.scheduled_date}
            min={plan.start_date}
            max={plan.end_date}
            aria-label={"调整日期 " + r.title}
            onChange={(e) => {
              if (e.target.value)
                update({
                  item_id: r.item_id,
                  scheduled_date: e.target.value,
                  reason: "手动调整日期",
                });
            }}
          />
          <span>{phase(r.status)}</span>
          {r.status === "pending" && (
            <Button
              disabled={busy}
              size="sm"
              variant="outline"
              onClick={() =>
                update({ item_id: r.item_id, status: "done", reason: "手动完成计划项" })
              }
            >
              标记完成
            </Button>
          )}
        </article>
      ))}
    </div>
  );
}
