import { useEffect, useState } from "react";
import { CalendarDays, CircleAlert, Pause, Play, Undo2, CalendarX2, ListChecks, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import { Resume } from "./preferences";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { call, native, refreshJobs } from "./desktop";
import { salary } from "./job-drawer";
import { Choice, Confirm } from "./shared";

import { recruiter, activityWarning, type Recruiter } from "./recruiter";
type Row = Recruiter & {
  id: number;
  session: string | null;
  source: string | null;
  item: number | null;
  date: string | null;
  executedAt?: string | null;
  title: string;
  company: string;
  salary: string;
  body: string;
  draft: string;
  ready: number;
  authorized: number;
  status: string;
  resettable?: boolean;
  attach?: boolean;
  task?: number;
  priority?: number;
  result?: string;
  stages?: string;
};

const labels: Record<string, string> = {
  planned: "待授权",
  failed: "执行失败",
  queued: "旧任务", ready: "排队中", expired: "待改期",
  sending: "投递中",
  review: "待核实",
  sent: "已发送",
  cancelled: "已取消",
  contacted: "已沟通",
  done: "已完成",
};
const groups = {
  "": "全部状态",
  today: "今日计划",
  todayExecuted: "今日已执行",
  todaySent: "今日已确认发送",
  todayFailed: "今日执行失败",
  todayReview: "今日待核实",
  failed: "执行失败",
  planned: "待授权",
  ready: "排队中", review: "待核实", expired: "待改期", sending: "投递中", queued: "旧任务",
  closed: "已结束",
};
function group(row: Row) {
  return row.status in groups ? row.status : "closed";
}

type Quota = { greetingUsed?: number; greetingRemaining?: number; greetingAt?: string };
function greetingSummary(day: Quota) {
  if (day.greetingUsed == null) return "今日打招呼额度待核对";
  return "今日已打招呼 " + day.greetingUsed + " 次 · 剩余 " + day.greetingRemaining + " 次";
}
type Day = Quota & {day:string; used:number; scheduled:number; paused:boolean; exhausted:boolean; reason:string; completed:number;
  plannedJobs?:number; failedJobs?:number; attempts?:number; claimedJobs?:number; reviewJobs?:number};
type Batch = Quota & {day:string; rows:Row[]; image:string; filename:string; used:number};
function Editor({ row, close }: { row: Row; close: () => void }) {
  const [body, edit] = useState(row.body);
  const [original] = useState(() => row.date || new Date().toLocaleDateString("sv-SE",{timeZone:"Asia/Shanghai"}));
  const [date, schedule] = useState(original);
  const [attach, include] = useState(!!row.attach);
  const [busy, lock] = useState("");
  const [error, warn] = useState("");
  const [discard, ask] = useState(false);
  async function act(op: "plan_save" | "ai") {
    if (busy) return;
    lock(op);
    warn("");
    try {
      if (op === "ai") {
        edit(await call("ai", { id: row.id, profile: localStorage.profile || "", template: localStorage.planTemplate || "" }));
        return;
      }
      await call(op, {
        id: row.id,
        session: row.session,
        item: row.item,
        date,
        attach,
        body: body.trim(),
        expected: {
          attach: !!row.attach,
          title: row.title,
          company: row.company,
          body: row.body,
          draft: row.draft,
          date: row.date,
        },
      });
      refreshJobs();
      close();
      toast.success("已保存计划");
    } catch (e) {
      warn(String(e));
    } finally {
      lock("");
    }
  }
  function dismiss() {
    if (busy) return;
    if (body !== row.body || date !== original || attach !== !!row.attach) ask(true);
    else close();
  }
  return (
    <Dialog open onOpenChange={(open) => !open && dismiss()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{row.title}</DialogTitle>
          <DialogDescription>
            {[row.company, salary(row.salary), recruiter(row)].filter(Boolean).join(" · ")}
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="plan-date">计划日期</FieldLabel>
            <Input
              type="date"
              id="plan-date"
              disabled={!!busy}
              value={date}
              onChange={(e) => schedule(e.target.value)}
            />
            <FieldDescription>北京时间，当日授权后按核对顺序执行。</FieldDescription>
          </Field>
          <Field>
            <FieldLabel><Checkbox checked={attach} onCheckedChange={v=>include(v===true)} />附上图片简历</FieldLabel>
          </Field>
          <Field>
            <div className="flex items-center justify-between gap-2">
              <FieldLabel htmlFor="plan-body">打招呼用语</FieldLabel>
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act("ai")}>
                {busy === "ai" ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <Sparkles data-icon="inline-start" />
                )}
                {body ? "重新生成" : "生成文案"}
              </Button>
            </div>
            <Textarea
              id="plan-body"
              rows={5}
              value={body}
              disabled={!!busy}
              placeholder="写下想和招聘者说的话"
              onChange={(e) => edit(e.target.value)}
            />
            <FieldDescription>
              {row.ready
                ? (activityWarning(row) || "") + "留空使用平台默认招呼。"
                : "缺少招聘者信息，请打开岗位详情补采。"}
            </FieldDescription>
          </Field>
        </FieldGroup>
        {error && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={!!busy || !date} onClick={() => act("plan_save")}>
            保存计划
          </Button>

        </DialogFooter>
        <Confirm
          open={discard}
          onOpenChange={ask}
          title="放弃未保存的修改？"
          description="计划日期和打招呼用语将恢复到上次保存的内容。"
          action="放弃"
          onConfirm={close}
        />
      </DialogContent>
    </Dialog>
  );
}

type Returnable = Row & { item: number };
function canReturn(row: Row): row is Returnable {
  return row.item != null && ["planned", "ready", "expired"].includes(row.status);
}
function canReset(row: Row): row is Returnable {
  return row.status === "failed" && row.item != null && !!row.task && row.resettable === true;
}
function selectable(row: Row): row is Returnable {
  return canReturn(row) || canReset(row);
}
function selectionKey(row: Row) {
  return JSON.stringify([row.session, row.id, row.item, row.date, row.status, row.task]);
}

function SessionLink({ id, open }: { id: string | null; open: (id: string) => void }) {
  if (!id) return <>—</>;
  return (
    <Button asChild variant="link" className="h-auto max-w-full justify-start p-0">
      <a href={`#session/${encodeURIComponent(id)}`} onClick={event => {
        event.preventDefault();
        open(id);
      }}>
        <span className="font-mono text-xs whitespace-normal wrap-anywhere underline">{id}</span>
      </a>
    </Button>
  );
}

export function Plans({ inspect, openSession }: { inspect: (id: number) => void; openSession: (id: string) => void }) {
  const [rows, setRows] = useState<Row[]>();
  const [day,update] = useState<Day>();
  const [batch,review] = useState<Batch>();
  const [confirmed,check] = useState(false);
  const [busy,lock] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [undo, setUndo] = useState<{ token: string; count: number }>();
  async function restorePlans() {
    if (!undo || busy) return;
    lock(true);
    try {
      const items: { item: number; id: number }[] = await call("batch_undo_skip", { token: undo.token });
      window.dispatchEvent(new CustomEvent("plan-restored", { detail: items.map(row => row.item) }));
      setUndo(undefined);
      setSelected(new Set());
      toast.success("已恢复 " + items.length + " 项排期，投递前需重新授权");
    } catch (error) {
      toast.error(String(error));
    } finally {
      lock(false);
      refreshJobs();
    }
  }
  const [returning, setReturning] = useState<Returnable[]>([]);
  const [resetting, setResetting] = useState<Returnable[]>([]);
  async function resetPlans() {
    if (busy || !resetting.length) return;
    lock(true);
    try {
      const items = resetting.map(({ id, item, task }) => ({ id, item, task }));
      await call("batch_reset_failed", { items, day: day?.day });
      setSelected(new Set());
      select("planned");
      toast.success("已恢复 " + items.length + " 项今日排期，投递前需重新授权");
    } catch (error) {
      toast.error(String(error));
    } finally {
      setResetting([]);
      lock(false);
      refreshJobs();
    }
  }
  async function cancelPlans() {
    if (busy || !returning.length) return;
    const items = returning.map(({ id, item, date, task }) => ({ id, item, date, task: task ?? null }));
    lock(true);
    try {
      const receipt = await call("batch_skip", { items });
      if (receipt?.token) setUndo({ token: receipt.token, count: items.length });
      window.dispatchEvent(new CustomEvent("plan-returned", { detail: items.map(row => row.item) }));
      toast.success("已取消 " + items.length + " 项计划，岗位已退回待处理");
      setSelected(new Set());
    } catch (error) {
      setSelected(new Set());
      toast.error(String(error));
    } finally {
      setReturning([]);
      lock(false);
      refreshJobs();
    }
  }
  async function action(op:string, params:object={}) {
    if(busy)return;
    lock(true);
    try {
      const data=await call(op,params);
      if(op==="batch_preview"){review(data);check(false)}
      else {
        review(undefined);
        refreshJobs();
        if (op === "batch_authorize") setSelected(new Set());
      }
    } catch(e){toast.error(String(e)); review(undefined)}
    finally{lock(false)}
  }
  const [filter, select] = useState("");
  const [editing, edit] = useState<Row>();
  const [error, warn] = useState("");
  useEffect(() => {
    let serial = 0;
    async function load() {
      const current = ++serial;
      try {
        const info = await call("delivery_progress");
        const data = await call("plan_rows");
        if (serial === current) {
          setRows(data.filter((row: Row) => row.status !== "candidate"));
          setUndo(info.undo ?? undefined);
          const eligible = new Set<string>(data.filter(selectable).map(selectionKey));
          setSelected(previous => {
            const current = [...previous].filter(key => eligible.has(key));
            return current.length === previous.size ? previous : new Set(current);
          });
          update(info);
          warn("");
        }
      } catch (e) {
        if (serial === current) warn(String(e));
      }
    }
    void load();
    const timer = setInterval(load, 4000);
    window.addEventListener("inbox-refresh", load);
    return () => {
      serial++;
      clearInterval(timer);
      window.removeEventListener("inbox-refresh", load);
    };
  }, []);
  const todayRows = rows?.filter(r => r.date === day?.day && r.status!=="cancelled") ?? [];
  const waiting = todayRows.filter(r=>r.status==="planned").length;
  const ready = todayRows.filter(r=>r.status==="ready").length;
  const executed = new Set(todayRows.filter(r=>r.executedAt).map(r=>r.id)).size;
  const countJobs = (...states: string[]) => new Set(todayRows.filter(r=>states.includes(r.status)).map(r=>r.id)).size;
  const pendingReview = countJobs("review");
  const sent = countJobs("sent","done");
  const failed = countJobs("failed");
  const planned = new Set(todayRows.filter(r=>r.status!=="cancelled").map(r=>r.id)).size;
  function changeFilter(value: string) {
    select(value);
    setSelected(new Set());
  }
  const visible = rows?.filter(r => {
    if (!filter.startsWith("today")) return !filter || group(r) === filter;
    if (r.date !== day?.day || r.status === "cancelled") return false;
    if (filter === "todayExecuted") return !!r.executedAt;
    if (filter === "todaySent") return r.status === "sent" || r.status === "done";
    if (filter === "todayFailed") return r.status === "failed";
    if (filter === "todayReview") return r.status === "review";
    return true;
  });
  const eligible = visible?.filter(selectable) ?? [];
  const chosen = eligible.filter(row => selected.has(selectionKey(row)));
  const retry = chosen.filter(canReset);
  const cancel = chosen.filter(canReturn);
  function toggle(row: Row, checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) next.add(selectionKey(row));
      else next.delete(selectionKey(row));
      return next;
    });
  }
  return (
    <main aria-label="投递计划" className="mx-auto flex h-full min-h-0 max-w-7xl flex-col gap-4 overflow-hidden p-4 sm:gap-6 sm:px-8 sm:py-6">
      <header data-tauri-drag-region className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">投递计划</h1>
        {!native && <Badge variant="outline">模拟预览</Badge>}
        <div className="ml-auto">
          <div className="flex items-center gap-2">
            <Choice label="投递状态" value={filter} onChange={changeFilter} options={groups} />
          </div>
        </div>
      </header>
      {day && <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-medium">{day.day} · 北京时间</h2>
          <div className="ml-auto flex flex-wrap gap-2">
            {(ready>0 || day.paused) && !day.exhausted && <Button variant="outline" disabled={busy} onClick={()=>action("batch_pause",{paused:!day.paused,day:day.day})}>
              {day.paused?<Play/>:<Pause/>}{day.paused?"恢复执行":"暂停执行"}
            </Button>}
            {waiting>0 && !day.exhausted && <Button disabled={busy} onClick={()=>action("batch_preview")}>
              <ListChecks/>核对今日投递（{waiting}）
            </Button>}
          </div>
        </div>
        <div role="group" aria-label="今日投递筛选" className="flex flex-wrap items-center gap-1 tabular-nums">
          {([
            ["today", "今日计划", planned],
            ["todayExecuted", "已执行", executed],
            ["todaySent", "已确认发送", sent],
            ["todayFailed", "执行失败", failed],
            ["todayReview", "待核实", pendingReview],
          ] as const).map(([key, title, count]) => (
            <Button key={key} type="button" size="sm" variant={filter === key ? "secondary" : "ghost"}
              aria-pressed={filter === key} onClick={() => changeFilter(filter === key ? "" : key)}>
              {title}
              {key === "todayReview" && count > 0
                ? <Badge variant="destructive">{count}</Badge>
                : <span className="font-semibold">{count}</span>}
            </Button>
          ))}
        </div>
        <Progress aria-label="今日执行进度" value={planned?100*Math.min(executed,planned)/planned:0}/>
        <FieldDescription>
          {greetingSummary(day)}
          {day.greetingAt ? " · 沟通记录更新于 " + day.greetingAt : " · 请在扩展核对沟通记录"}
          {ready>0 && " · 排队中 "+ready}{day.paused && " · 已暂停，执行中的任务仍可能完成"}
          {day.exhausted && " · 平台额度已耗尽"}
        </FieldDescription>
        {day.reason && <Alert><AlertDescription>{day.reason}</AlertDescription></Alert>}
      </section>}
      {filter === "todayReview" && pendingReview > 0 && (
        <p className="text-sm text-muted-foreground">发送结果未确认。打开 BOSS 私信可自动核实有发送回执的默认招呼。专属文案和附件请逐项核对，避免重发。</p>
      )}
      {batch && <Dialog open onOpenChange={v=>!v&&!busy&&review(undefined)}>
        <DialogContent className="max-h-[90dvh] sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>核对今日投递 · {batch.rows.length} 个岗位</DialogTitle>
            <DialogDescription>{batch.day} 北京时间当天有效 · {greetingSummary(batch)}。{native?"授权后扩展会按以下顺序真实发起沟通。":"模拟数据，不会发出消息。"}使用专属招呼前请关闭平台自动招呼。</DialogDescription>
          </DialogHeader>
          <div className="flex max-h-[45vh] flex-col gap-3 overflow-auto">
            {batch.rows.map((r,i)=><article key={r.item} className="border-b pb-3 text-sm wrap-anywhere">
              <strong>{i+1}. {r.title} · {r.company} · #{r.id}</strong>
              <FieldDescription>{recruiter(r)} · {r.attach?batch.filename:"无附件"}</FieldDescription>
              <p className="whitespace-pre-wrap">{r.body||"平台默认招呼（由平台决定内容）"}</p>
            </article>)}
            {batch.image && <Resume image={batch.image} filename={batch.filename}/>}
          </div>
          <FieldLabel><Checkbox checked={confirmed} onCheckedChange={v=>check(v===true)}/>已核对账号、平台额度、全部岗位、招呼和附件</FieldLabel>
          <DialogFooter><Button variant="outline" disabled={busy} onClick={()=>review(undefined)}>取消</Button>
            <Button disabled={busy||!confirmed} onClick={()=>action("batch_authorize",{expected:batch,confirmed:true})}>授权今日 {batch.rows.length} 个岗位</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
      {error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {undo && (
        <div className="flex shrink-0 items-center justify-between gap-2">
          <span className="text-sm text-muted-foreground">上次取消了 {undo.count} 项投递计划</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={restorePlans}>
            <Undo2 data-icon="inline-start" />撤销
          </Button>
        </div>
      )}
      {resetting.length > 0 && (
        <Confirm open onOpenChange={open => { if (!open) setResetting([]); }}
          title={"恢复 " + resetting.length + " 个失败岗位？"}
          description="恢复到今日待授权列表，保留原招呼和附件选项。不会自动发送。"
          action="恢复排期" onConfirm={resetPlans} />
      )}
      {returning.length > 0 && (
        <Confirm
          open
          onOpenChange={open => { if (!open) setReturning([]); }}
          title={"取消 " + returning.length + " 项投递计划？"}
          description="所选岗位将退回「全部岗位」的「待处理」，同时撤销对应的待执行授权。其他计划保持不变。"
          action="确认退回待处理"
          onConfirm={cancelPlans}
        />
      )}
      {!visible ? (
        !error && <Spinner />
      ) : !visible.length ? (
        <Empty className="min-h-0 overflow-auto">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarDays />
            </EmptyMedia>
            <EmptyTitle>{rows?.length ? "没有匹配的岗位" : "暂无投递计划"}</EmptyTitle>
            <EmptyDescription>
              {rows?.length
                ? "切换状态查看其他安排。"
                : "候选尚未排期。请在聊天中让助手制定投递计划。"}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          {chosen.length>0 && <div className="flex shrink-0 flex-wrap items-center gap-2">
            <span className="mr-auto text-sm text-muted-foreground tabular-nums" aria-live="polite">
              已选 {chosen.length} / {eligible.length} 项
            </span>
            {chosen.length > 0 && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSelected(new Set())}>
                清空选择
              </Button>
            )}
            {retry.length>0 && <Button size="sm" variant="outline" disabled={busy}
              onClick={() => setResetting(retry)}>
              <Undo2 data-icon="inline-start" />恢复排期{retry.length ? ` (${retry.length})` : ""}
            </Button>}
            {cancel.length>0 && <Button size="sm" variant="outline" disabled={busy}
              onClick={() => setReturning(cancel)}>
              <CalendarX2 data-icon="inline-start" />取消排期（{cancel.length}）
            </Button>}
          </div>}
        <Table key={filter} aria-label="投递安排" className="max-sm:table-fixed"
          containerClassName="min-h-0 flex-1 overflow-auto overscroll-contain [scroll-padding-top:2.5rem]">
          <TableHeader className="sticky top-0 z-10 bg-background">
            <TableRow>
              {eligible.length>0 && <TableHead className="w-9">
                <Checkbox aria-label="全选当前筛选中可操作的计划" disabled={busy || !eligible.length}
                  checked={!chosen.length ? false : chosen.length === eligible.length ? true : "indeterminate"}
                  onCheckedChange={value => setSelected(new Set(value === true ? eligible.map(selectionKey) : []))} />
              </TableHead>}
              <TableHead>岗位</TableHead>
              <TableHead className="hidden sm:table-cell">计划日期</TableHead>
              <TableHead className="hidden sm:table-cell">会话</TableHead>
              <TableHead className="hidden md:table-cell">打招呼用语</TableHead>
              <TableHead className="hidden sm:table-cell" title="扩展领取任务的北京时间">执行时间</TableHead>
              <TableHead className="max-sm:w-16">状态</TableHead>
              <TableHead className="text-right max-sm:w-24">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((r) => (
              <TableRow key={selectionKey(r)} data-state={selected.has(selectionKey(r)) ? "selected" : undefined}>
                {eligible.length>0 && <TableCell>
                  {selectable(r) && <Checkbox aria-label={"选择 " + r.company + " " + r.title}
                    disabled={busy || !selectable(r)} checked={selected.has(selectionKey(r))}
                    onCheckedChange={value => toggle(r, value === true)} />}
                </TableCell>}
                <TableCell className="max-w-56 whitespace-normal">
                  <Button
                    variant="link"
                    className="h-auto max-w-full justify-start p-0"
                    onClick={() => inspect(r.id)}
                  >
                    <span className="truncate max-sm:whitespace-normal max-sm:wrap-anywhere">{r.title}</span>
                  </Button>
                  <FieldDescription className="truncate">
                    {[r.company, salary(r.salary), recruiter(r)].filter(Boolean).join(" · ")}
                  </FieldDescription>
                  <FieldDescription className="sm:hidden">{r.date}{r.executedAt && " · 执行于 "+r.executedAt.slice(11)}</FieldDescription>
                  <div className="sm:hidden"><SessionLink id={r.session} open={openSession} /></div>
                </TableCell>
                <TableCell className="hidden max-w-40 sm:table-cell">
                  {r.date || "—"}{r.priority ? " · #" + r.priority : ""}
                </TableCell>
                <TableCell className="hidden w-44 max-w-44 sm:table-cell 2xl:w-72 2xl:max-w-72">
                  <SessionLink id={r.session} open={openSession} />
                </TableCell>
                <TableCell className="hidden max-w-48 truncate md:table-cell" title={r.body}>
                  {r.body || "平台默认招呼"}
                  <FieldDescription>{r.attach ? "附简历截图" : "无附件"}</FieldDescription>
                </TableCell>
                <TableCell className="hidden tabular-nums sm:table-cell" title={r.executedAt ? r.executedAt+" 北京时间" : "尚无执行记录"}>
                  {r.executedAt ? (r.executedAt.startsWith(day?.day || " ") ? r.executedAt.slice(11) : r.executedAt.slice(5)) : "—"}
                </TableCell>
                <TableCell className="max-w-40">
                  <Badge variant={r.status === "failed" ? "destructive" : r.status==="review" ? "outline" : "secondary"}>
                    {labels[r.status] || r.status}
                  </Badge>
                  {(r.result || r.stages) && <details className="mt-1 text-xs text-muted-foreground whitespace-normal wrap-anywhere">
                    <summary className="cursor-pointer truncate" title={r.result}>{r.status==="failed" ? r.result || "失败原因" : r.status==="review" ? (r.result?.includes("附件") || r.result?.includes("图片") ? "附件待确认" : "查看核实原因") : "执行详情"}</summary>
                    {r.result && <p>{r.result}</p>}
                    {r.stages && <p>{r.stages}</p>}
                  </details>}
                </TableCell>
                <TableCell className="text-right whitespace-normal">
                  {r.status==="failed" && canReset(r) ? <Button size="sm" variant="outline" disabled={busy} onClick={()=>setResetting([r])}>恢复排期</Button> :
                   r.status==="ready" && canReturn(r) ? <Button size="sm" variant="outline" disabled={busy} onClick={()=>setReturning([r])}>取消排期</Button> :
                   ["planned","expired"].includes(r.status) ? (
                    <Button size="sm" variant="outline" onClick={() => edit(r)}>
                      编辑计划
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => inspect(r.id)}
                    >
                      {r.status === "queued" && !r.authorized
                        ? "查看旧任务"
                        : r.status === "review"
                          ? "核实结果"
                          : "查看详情"}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        </div>
      )}
      {editing && <Editor row={editing} close={() => edit(undefined)} />}
    </main>
  );
}
