import { useEffect, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogFooter,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel, FieldGroup } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SelectGroup,
} from "@/components/ui/select";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
  DrawerClose,
} from "@/components/ui/drawer";
import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell } from "@/components/ui/table";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationEllipsis,
} from "@/components/ui/pagination";
import {
  useReactTable,
  getCoreRowModel,
  getPaginationRowModel,
  type PaginationState,
} from "@tanstack/react-table";
import { cn } from "@/cn";
import {
  CircleCheck,
  CircleHelp,
  CircleX,
  ListFilter,
  ScanSearch,
  Send,
  ScrollText,
  Pause,
  Play,
  CheckCheck,
  BriefcaseBusiness,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  X,
  RefreshCw,
} from "lucide-react";

type Choice = { id: string; greeting: string; attach: boolean };
type Job = {
  id: string;
  title: string;
  company: string;
  city: string;
  salary: string;
  recruiter: string;
  jd: string;
  contacted: boolean;
  experience: string;
  verdict: "pass" | "fail" | "unknown";
  reasons: { label: string; result: "pass" | "fail" | "unknown"; detail: string }[];
  analysis?: { why: string; risk: string; evidence: string; greeting: string };
};
type Rules = { [K in keyof typeof labels]: K extends "minSalary" | "maxDays" ? number : string };
const labels = {
  cities: "城市",
  titles: "职位包含",
  company: "公司包含",
  blacklist: "排除公司",
  keywords: "JD 包含",
  exclude: "职位或 JD 排除",
  minSalary: "月薪下限（K）",
  maxDays: "活跃天数上限",
  prefer: "优先技能",
};
type Task = {
  status: string;
  nextAt: number;
  items: (Choice & { status: string; stage: string })[];
  events: { seq: number; at: number; job: string; message: string }[];
};
type Page = "jobs" | "candidates" | "log";
export type Snapshot = {
  page: Page;
  session?: string;
  version?: number;
  discarded?: boolean;
  sessions: { id: string; count: number; version: number; created: number }[];
  collection?: {
    id: string;
    status: string;
    error?: string;
    windows: number;
    seen: number;
    duplicates: number;
    created: number;
  };

  id: string;

  rows: Job[];
  rules: Rules;
  task?: Task;
  source: string;
  history: { id: string; count: number; status: string }[];
};
type Call = (name: string, args: Record<string, unknown>) => Promise<Snapshot>;
const verdicts = { pass: "通过", fail: "不符合", unknown: "待补充" };
const states = {
  running: "执行中",
  paused: "已暂停",
  stopping: "正在停止",
  stopped: "已停止",
  completed: "已结束",
  queued: "排队中",
  success: "成功",
  skipped: "跳过",
  review: "待核实",
  failed: "失败",
  cancelled: "已取消",
};
const file = "示例简历 · 后端.pdf";
function Detail({ job, choice, close }: { job: Job; choice?: Choice; close: () => void }) {
  return (
    <Drawer
      direction="right"
      open
      onOpenChange={(value) => {
        if (!value) close();
      }}
    >
      <DrawerContent className="data-[vaul-drawer-direction=right]:w-[92vw] data-[vaul-drawer-direction=right]:max-w-md data-[vaul-drawer-direction=right]:sm:max-w-lg">
        <DrawerHeader className="gap-2 border-b p-5">
          <div className="flex items-center justify-between gap-2">
            <DrawerTitle>
              {job.title} · {job.salary}
            </DrawerTitle>
            <DrawerClose asChild>
              <Button variant="ghost" size="icon" aria-label="关闭详情">
                <X />
              </Button>
            </DrawerClose>
          </div>
          <DrawerDescription>
            {job.company} · {job.city} · {job.experience} · {job.recruiter}
          </DrawerDescription>
        </DrawerHeader>
        <div className="flex flex-col gap-5 overflow-y-auto p-5 wrap-anywhere" data-vaul-no-drag>
          <section className="flex flex-col gap-2">
            <h3 className="font-semibold">岗位描述 · JD</h3>
            <p className="whitespace-pre-wrap leading-7">{job.jd || "尚未取得完整 JD"}</p>
          </section>
          {choice && (
            <section className="flex flex-col gap-2">
              <h3 className="font-semibold">授权内容</h3>
              <p className="whitespace-pre-wrap">{choice.greeting}</p>
              <p className="text-xs text-muted-foreground">{choice.attach ? file : "无附件"}</p>
            </section>
          )}
          {job.analysis && (
            <section className="flex flex-col gap-2 leading-relaxed">
              <h3 className="font-semibold">推荐理由</h3>
              <p>{job.analysis.why}</p>
              <blockquote className="border-l-2 pl-3 text-muted-foreground">
                「{job.analysis.evidence}」
              </blockquote>
              <p>待确认 · {job.analysis.risk}</p>
            </section>
          )}
          <section className="flex flex-col gap-3">
            <h3 className="font-semibold">规则明细 · {verdicts[job.verdict]}</h3>
            {job.reasons.map((r) => {
              const Icon = { pass: CircleCheck, fail: CircleX, unknown: CircleHelp }[r.result];
              return (
                <div key={r.label} className="flex items-start gap-2">
                  <Icon className="mt-0.5 size-3.5 shrink-0" />
                  <strong>
                    {r.label} · {verdicts[r.result]}
                  </strong>
                  <span className="flex-1 text-muted-foreground">{r.detail}</span>
                </div>
              );
            })}
          </section>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
function Editor({
  rules,
  apply,
  busy,
  label,
}: {
  label: string;
  rules: Rules;
  apply: (r: Rules) => void;
  busy: boolean;
}) {
  const [draft, set] = useState(rules);
  return (
    <section className="flex flex-col gap-4 rounded-2xl bg-card p-5">
      <FieldGroup className="grid gap-3 sm:grid-cols-3">
        {Object.entries(labels).map(([key, label]) => {
          const numeric = typeof rules[key] === "number";
          return (
            <Field key={key}>
              <FieldLabel htmlFor={key}>{label}</FieldLabel>
              <Input
                id={key}
                type={numeric ? "number" : "text"}
                required={numeric}
                min={0}
                max={999}
                value={numeric && Number.isNaN(draft[key]) ? "" : draft[key]}
                maxLength={150}
                onChange={(e) => set({ ...draft, [key]: numeric ? e.target.valueAsNumber : e.target.value })}
              />
            </Field>
          );
        })}
      </FieldGroup>
      <p className="text-xs text-muted-foreground">
        多个词用逗号分隔，任一命中即可。留空或填 0 停用。优先技能只影响排序。
      </p>
      <Button
        type="button"
        onClick={() => apply(draft)}
        disabled={
          busy || [draft.minSalary, draft.maxDays].some((n) => !Number.isInteger(n) || n < 0 || n > 999)
        }
      >
        {label}
      </Button>
    </section>
  );
}

function Execution({
  open,
  data,
  control,
  busy,
}: {
  data: Snapshot;
  open: (job: Job) => void;
  control: (action: string) => void;
  busy: boolean;
}) {
  const [filter, set] = useState("");
  const task = data.task;
  if (!task)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>还没有投递任务</EmptyTitle>核对候选并确认后，进度会显示在这里。
        </EmptyHeader>
      </Empty>
    );
  const count = (s: string) => task.items.filter((i) => i.status === s).length;
  const done = task.items.length - count("queued") - count("running");
  const remaining = Math.max(0, Math.ceil((task.nextAt - Date.now()) / 1000));
  const active = task.status === "running" || task.status === "paused";
  const names = Object.fromEntries(data.rows.map((j) => [j.id, j.title]));
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-2xl bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="mr-auto">
            {states[task.status]} · 已处理 {done} / {task.items.length}
          </strong>
          {active && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => control(task.status === "paused" ? "resume" : "pause")}
              >
                {task.status === "paused" ? (
                  <>
                    <Play />
                    继续
                  </>
                ) : (
                  <>
                    <Pause />
                    暂停
                  </>
                )}
              </Button>
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => control("stop")}>
                停止
              </Button>
            </>
          )}
        </div>
        <Progress aria-label="批次进度" value={(100 * done) / task.items.length} />
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {["success", "skipped", "failed", "review", "cancelled"].map((s) => (
            <span key={s}>
              {states[s]} {count(s)}
            </span>
          ))}
        </div>
        {remaining > 0 && task.status === "running" && <p>下一岗位将在 {remaining} 秒后开始</p>}
        {task.items.map((i) => (
          <button
            type="button"
            key={i.id}
            className="flex cursor-pointer flex-wrap items-center gap-2 text-left"
            onClick={() => open(data.rows.find((j) => j.id === i.id)!)}
          >
            <Badge variant="outline">{states[i.status]}</Badge>
            <span>{names[i.id]}</span>
            <span className="ml-auto text-xs text-muted-foreground">{i.stage}</span>
            <ChevronRight className="size-4 text-muted-foreground" />
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto font-semibold">执行日志 · {task.events.length}</h2>
        <Input
          className="max-w-48"
          placeholder="搜索岗位或事件"
          aria-label="搜索日志"
          value={filter}
          onChange={(e) => set(e.target.value)}
        />
      </div>
      <ol className="divide-y rounded-2xl bg-card px-4">
        {task.events
          .filter((e) => [names[e.job], e.message].join(" ").includes(filter))
          .map((e) => (
            <li key={e.seq} className="flex flex-wrap gap-x-3 py-3 text-xs">
              <time className="text-muted-foreground tabular-nums">
                {new Date(e.at).toLocaleTimeString("zh-CN", { hour12: false })}
              </time>
              <span className="font-medium">{names[e.job] || "本批"}</span>
              <span>{e.message}</span>
            </li>
          ))}
      </ol>
    </section>
  );
}

type Invoke = (name: string, args?: Record<string, unknown>) => void;
type Props = { data: Snapshot; busy: boolean; invoke: Invoke; open: (job: Job) => void };
const pageNames = { jobs: "全部岗位", candidates: "候选", log: "执行任务" };
const pageTools = { jobs: "show_jobs", candidates: "show_candidates", log: "show_delivery" };
const time = (ms: number) =>
  new Date(ms).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
function useLibraryFilters() {
  const [term, search] = useState("");
  const [status, filter] = useState("all");
  const [pagination, paginate] = useState<PaginationState>({ pageIndex: 0, pageSize: 6 });
  return { term, search, status, filter, pagination, paginate };
}
function Library({
  data,
  busy,
  invoke,
  open,
  filters,
}: Props & { filters: ReturnType<typeof useLibraryFilters> }) {
  const { term, search, status, filter, pagination, paginate } = filters;
  const reset = () => paginate({ ...pagination, pageIndex: 0 });
  const rows = data.rows.filter(
    (j) =>
      (status === "all" || j.contacted === (status === "contacted")) &&
      [j.title, j.company, j.city, j.jd, j.recruiter]
        .join(" ")
        .toLowerCase()
        .includes(term.toLowerCase().trim()),
  );
  const table = useReactTable({
    data: rows,
    columns: [{ accessorKey: "id" }],
    getRowId: (j) => j.id,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    state: { pagination },
    onPaginationChange: paginate,
    autoResetPageIndex: false,
  });
  const page = pagination.pageIndex,
    pages = table.getPageCount();
  useEffect(() => {
    if (page >= pages && page > 0) table.setPageIndex(Math.max(0, pages - 1));
  }, [pages, page, table]);
  const c = data.collection;
  const active = c?.status === "running" || c?.status === "queued";
  return (
    <>
      <section className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
        <ScanSearch className="size-5 text-muted-foreground" />
        <div className="mr-auto flex flex-col gap-1" aria-live="polite">
          <strong>
            {active
              ? "正在采集"
              : c?.status === "failed"
                ? "采集失败"
                : c?.status === "partial"
                  ? "采集未到末尾"
                  : c
                    ? "上次采集 · " + time(c.created)
                    : "本地岗位库"}
          </strong>
          <span className="text-xs text-muted-foreground">
            {c
              ? c.error ||
                c.windows +
                  " 屏 · 读取 " +
                  c.seen +
                  " · 重复 " +
                  c.duplicates +
                  " · 本次去重后 " +
                  (c.seen - c.duplicates)
              : "手动启动采集，或让 Agent 发起采集。"}
          </span>
        </div>
        <Button
          variant="outline"
          size="icon"
          aria-label="刷新岗位库"
          disabled={busy}
          onClick={() => invoke("show_jobs")}
        >
          <RefreshCw />
        </Button>
        <Button disabled={busy || active} onClick={() => invoke("collect_demo")}>
          {active ? "采集中…" : "开始采集"}
        </Button>
      </section>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="min-w-44 flex-1"
          placeholder="搜索岗位、公司、城市或 JD"
          aria-label="搜索岗位"
          value={term}
          onChange={(e) => {
            search(e.target.value);
            reset();
          }}
        />
        <Select
          value={status}
          onValueChange={(v) => {
            filter(v);
            reset();
          }}
        >
          <SelectTrigger aria-label="沟通状态">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="all">全部状态</SelectItem>
              <SelectItem value="new">未处理</SelectItem>
              <SelectItem value="contacted">已沟通</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">岗位 / 公司</TableHead>
              <TableHead>薪资</TableHead>
              <TableHead className="hidden sm:table-cell">城市</TableHead>
              <TableHead className="hidden md:table-cell">经验</TableHead>
              <TableHead className="hidden sm:table-cell">招聘者</TableHead>
              <TableHead>状态</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.map(({ original: j }) => (
              <TableRow className="cursor-pointer" key={j.id} onClick={() => open(j)}>
                <TableCell className="whitespace-normal py-3 pl-4">
                  <button
                    className="text-left font-medium hover:underline"
                    type="button"
                    aria-label={"查看" + j.title}
                  >
                    {j.title}
                  </button>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {j.company}
                    <span className="sm:hidden"> · {j.city}</span>
                  </div>
                </TableCell>
                <TableCell>{j.salary}</TableCell>
                <TableCell className="hidden sm:table-cell">{j.city}</TableCell>
                <TableCell className="hidden md:table-cell">{j.experience}</TableCell>
                <TableCell className="hidden sm:table-cell">{j.recruiter}</TableCell>
                <TableCell>
                  <Badge variant={j.contacted ? "secondary" : "outline"}>
                    {j.contacted ? "已沟通" : "未处理"}
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {!rows.length && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                {data.rows.length
                  ? "没有符合条件的岗位"
                  : active
                    ? "正在读取模拟岗位…"
                    : "还没有岗位，请先采集"}
              </EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          共 {rows.length} 个岗位 · 每页 {pagination.pageSize} 个
        </span>
        {pages > 1 && (
          <Pagination className="mx-0 w-auto" aria-label="岗位分页">
            <PaginationContent>
              <PaginationItem>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="上一页"
                  disabled={!table.getCanPreviousPage()}
                  onClick={() => table.previousPage()}
                >
                  <ChevronLeft />
                </Button>
              </PaginationItem>
              {Array.from({ length: pages }, (_, i) => i).map((i) =>
                i === 0 || i === pages - 1 || Math.abs(i - page) <= 1 ? (
                  <PaginationItem key={i}>
                    <Button
                      size="icon-sm"
                      variant={i === page ? "outline" : "ghost"}
                      aria-current={i === page ? "page" : undefined}
                      onClick={() => table.setPageIndex(i)}
                    >
                      {i + 1}
                    </Button>
                  </PaginationItem>
                ) : Math.abs(i - page) === 2 ? (
                  <PaginationItem key={i}>
                    <PaginationEllipsis />
                  </PaginationItem>
                ) : null,
              )}
              <PaginationItem>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="下一页"
                  disabled={!table.getCanNextPage()}
                  onClick={() => table.nextPage()}
                >
                  <ChevronRight />
                </Button>
              </PaginationItem>
            </PaginationContent>
          </Pagination>
        )}
      </div>
    </>
  );
}

function Candidates({
  data,
  busy,
  invoke,
  open,
  selected,
  select,
}: Props & { selected: Choice[]; select: (items: Choice[]) => void }) {
  const { id, rows, task } = data;

  const [confirm, review] = useState(false);
  const candidates = rows.filter((j) => j.analysis);
  function change(item: Choice, patch: Partial<Choice>) {
    select(selected.map((s) => (s.id === item.id ? { ...s, ...patch } : s)));
  }
  useEffect(() => {
    if (busy) review(false);
  }, [busy]);
  if (data.discarded)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>已舍弃这批候选</EmptyTitle>请让 Agent 重新提案，或从全部岗位新建候选。
        </EmptyHeader>
      </Empty>
    );
  return (
    <>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          {data.source} · 第 {data.version} 版
        </span>
        <span>
          规则通过 {rows.filter((j) => j.verdict === "pass").length}（含已沟通{" "}
          {rows.filter((j) => j.contacted && j.verdict === "pass").length}）
        </span>
        {Object.entries(verdicts)
          .filter(([v]) => v !== "pass")
          .map(([v, label]) => (
            <span key={v}>
              {label} {rows.filter((j) => j.verdict === v).length}
            </span>
          ))}
      </div>
      {!candidates.length && (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>没有可投递的候选</EmptyTitle>可修改规则重新筛选。
          </EmptyHeader>
        </Empty>
      )}
      {candidates.map((job) => {
        const item = selected.find((s) => s.id === job.id),
          analysis = job.analysis!;
        return (
          <article
            key={job.id}
            className={cn(
              "flex cursor-pointer flex-col gap-3 rounded-2xl border bg-card p-4 transition-colors hover:border-foreground/40",
              item && "border-primary",
            )}
            onClick={() => open(job)}
          >
            <div className="flex items-start gap-3">
              {!task && (
                <Checkbox
                  className="mt-1"
                  disabled={busy}
                  aria-label={"选择" + job.title}
                  checked={!!item}
                  onClick={(e) => e.stopPropagation()}
                  onCheckedChange={(on) =>
                    select(
                      on
                        ? [...selected, { id: job.id, greeting: analysis.greeting, attach: false }]
                        : selected.filter((s) => s !== item),
                    )
                  }
                />
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-x-2">
                  <h2 className="mr-auto text-base font-semibold">
                    <button type="button" className="text-left" aria-label={"查看" + job.title + "的 JD"}>
                      {job.title}
                    </button>
                  </h2>
                  <b>{job.salary}</b>
                  <ChevronRight className="size-4 text-muted-foreground" />
                </div>
                <p className="text-xs text-muted-foreground">
                  {job.company} · {job.city} · {job.experience} · {job.recruiter}
                </p>
                <p className="line-clamp-2 leading-relaxed">{analysis.why}</p>
              </div>
            </div>
            {item && (
              <FieldGroup className="gap-2" onClick={(e) => e.stopPropagation()}>
                <Field>
                  <FieldLabel htmlFor={job.id}>发送给 {job.recruiter} 的招呼</FieldLabel>
                  <Textarea
                    id={job.id}
                    maxLength={500}
                    value={item.greeting}
                    onChange={(e) => change(item, { greeting: e.target.value })}
                  />
                </Field>
                <Field orientation="horizontal">
                  <Checkbox
                    id={"a" + job.id}
                    checked={item.attach}
                    onCheckedChange={(v) => change(item, { attach: v === true })}
                  />
                  <FieldLabel htmlFor={"a" + job.id}>附上{file}</FieldLabel>
                </Field>
              </FieldGroup>
            )}
          </article>
        );
      })}
      {task ? (
        <Button onClick={() => invoke("show_delivery", { run: id })}>本批已授权，查看执行任务</Button>
      ) : (
        <footer className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 bg-workspace py-3">
          <span className="text-xs text-muted-foreground">仅模拟账号 · 不会联系真人</span>
          <Button
            size="lg"
            disabled={!!busy || !selected.length || selected.some((s) => !s.greeting.trim())}
            onClick={() => review(true)}
          >
            <Send />
            核对投递 · {selected.length}
          </Button>
        </footer>
      )}
      <AlertDialog open={confirm} onOpenChange={review}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认并授权模拟投递</AlertDialogTitle>
            <AlertDialogDescription>
              仅执行以下 {selected.length} 个岗位，点击确认后立即开始。所有消息只进入本地模拟聊天窗口。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="max-h-[50vh] overflow-y-auto">
            {selected.map((item) => {
              const j = rows.find((r) => r.id === item.id)!;
              return (
                <div key={item.id} className="flex flex-col gap-1 py-2 text-sm">
                  <strong>
                    {j.title} · {j.company} · {j.recruiter}
                  </strong>
                  <p className="whitespace-pre-wrap break-words">{item.greeting}</p>
                  <span className="text-xs text-muted-foreground">{item.attach ? file : "无附件"}</span>
                </div>
              );
            })}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>返回修改</AlertDialogCancel>
            <Button disabled={!!busy} onClick={() => invoke("authorize_demo", { run: id, items: selected })}>
              确认并开始模拟投递
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
export function Workflow({ initial, call }: { initial: Snapshot; call: Call }) {
  const [data, set] = useState(initial);
  const filters = useLibraryFilters();
  const [drafts, setDrafts] = useState<Record<string, Choice[]>>({});
  const [lastPage, setLastPage] = useState<Partial<Record<Page, string>>>({ [initial.page]: initial.id });
  const [job, open] = useState<Job | null>(null);
  const [busy, lock] = useState(false);
  const [editing, edit] = useState(false);
  const [error, warn] = useState("");
  const { id, page, session, task, collection } = data;
  const collecting = page === "jobs" && ["queued", "running"].includes(collection?.status);
  const executing = page === "log" && ["running", "paused", "stopping"].includes(task?.status);
  const invoke: Invoke = async (name, args = {}) => {
    if (busy) return;
    lock(true);
    warn("");
    try {
      const next = await call(name, args);
      set(next);
      setLastPage((previous) => ({ ...previous, [next.page]: next.discarded ? "" : next.id }));
      edit(false);
      open(null);
      if (next.page !== page || next.id !== id) window.scrollTo(0, 0);
    } catch (e) {
      warn(String(e));
    } finally {
      lock(false);
    }
  };
  useEffect(() => {
    if (busy || (!collecting && !executing)) return;
    let live = true,
      timer: number;
    async function reload() {
      try {
        const result = await (collecting ? call("show_jobs", {}) : call("show_delivery", { run: id }));
        if (live) {
          set(result);
          warn("");
        }
      } catch (e) {
        if (live) warn(String(e));
      }
      if (live) timer = window.setTimeout(reload, 500);
    }
    timer = window.setTimeout(reload, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [busy, id, collecting, executing, call]);
  const library = page === "jobs",
    candidate = page === "candidates";
  const options = candidate ? data.sessions : data.history;
  const current = options.find((o) => o.id === (candidate ? session : id));
  function summary(o: Snapshot["sessions"][number] | Snapshot["history"][number]) {
    return [o.id.slice(0, 6), o.count + " 岗", "status" in o ? states[o.status] : time(o.created)].join(
      " · ",
    );
  }
  const canScreen = library ? !!data.rows.length : candidate && !!id && !task && !data.discarded;
  const props = { data, busy, invoke, open };
  return (
    <main
      className={cn(
        "mx-auto flex min-h-dvh flex-col gap-4 p-4 text-sm wrap-anywhere sm:p-6",
        library ? "max-w-5xl" : "max-w-3xl",
      )}
    >
      <header className="mb-1 flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <div className="flex items-center gap-2 font-semibold">
          Applyst <Badge variant="secondary">本地模拟</Badge>
        </div>
        <nav className="flex flex-wrap gap-1" aria-label="主导航">
          {(
            [
              ["jobs", BriefcaseBusiness],
              ["candidates", CheckCheck],
              ["log", ScrollText],
            ] as const
          ).map(([key, Icon]) => (
            <Button
              key={key}
              variant={key === page ? "secondary" : "ghost"}
              size="sm"
              aria-current={key === page ? "page" : undefined}
              disabled={busy}
              onClick={() => {
                if (page !== key) {
                  const run = lastPage[key];
                  invoke(pageTools[key], run ? { run } : {});
                }
              }}
            >
              <Icon />
              {pageNames[key]}
            </Button>
          ))}
        </nav>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">
          {pageNames[page]}
          {library
            ? " · " + data.rows.length
            : candidate && id && !data.discarded
              ? " · " + data.rows.filter((j) => j.analysis).length
              : ""}
        </h1>
        {!library && options.length > 0 && (
          <DropdownMenu key={page}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                disabled={busy}
                aria-label={candidate ? "切换候选会话" : "切换执行任务"}
              >
                {current ? summary(current) : "查看其他批次"}
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {options.map((o) => (
                <DropdownMenuItem key={o.id} onSelect={() => invoke(pageTools[page], { run: o.id })}>
                  {summary(o)}
                  {current?.id === o.id && <CircleCheck className="ml-auto" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {candidate && id && !data.discarded && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="刷新候选版本"
            disabled={busy}
            onClick={() => invoke("show_candidates", { run: id })}
          >
            <RefreshCw />
          </Button>
        )}
        {canScreen && (
          <Button variant="outline" disabled={busy} onClick={() => edit(!editing)}>
            <ListFilter />
            筛选规则
          </Button>
        )}
        {library && (
          <Button
            disabled={busy || !canScreen || collecting || editing}
            onClick={() => invoke("screen_jobs", { rules: data.rules })}
          >
            新建候选
          </Button>
        )}
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {editing && canScreen && (
        <Editor
          rules={data.rules}
          busy={busy || collecting}
          label={library ? "保存规则并新建候选" : "保存并重筛本批"}
          apply={(rules) => invoke("screen_jobs", library ? { rules } : { rules, run: id })}
        />
      )}
      {library ? (
        <Library {...props} filters={filters} />
      ) : candidate ? (
        id ? (
          <Candidates
            key={id}
            {...props}
            selected={task ? [] : drafts[id] || []}
            select={(items) => setDrafts((prev) => ({ ...prev, [id]: items }))}
          />
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>还没有候选</EmptyTitle>从全部岗位新建候选，或让 Agent 分析 JD 后提交。
            </EmptyHeader>
            <Button onClick={() => invoke("show_jobs")}>查看全部岗位</Button>
          </Empty>
        )
      ) : (
        <Execution
          open={open}
          key={id}
          data={data}
          busy={busy}
          control={(action) => invoke("control_demo", { run: id, action })}
        />
      )}
      {job && <Detail job={job} choice={task?.items.find((i) => i.id === job.id)} close={() => open(null)} />}
    </main>
  );
}
