import { useEffect, useRef, useState } from "react";
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { Search, RefreshCw, Compass, Square, Inbox } from "lucide-react";
import { toast } from "sonner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { InputGroup, InputGroupInput, InputGroupAddon } from "@/components/ui/input-group";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Choice, Confirm } from "./shared";
import { call, refreshJobs } from "./desktop";
import { phase } from "./agent-actions";
import { Batch, JobLink, salary } from "./job-drawer";

function pageNumbers(current: number, total: number) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  if (current <= 4) return [1, 2, 3, 4, 5, null, total];
  if (current >= total - 3) return [1, null, total - 4, total - 3, total - 2, total - 1, total];
  return [1, null, current - 1, current, current + 1, null, total];
}

import { ArrowDown, ArrowUpDown, CircleDashed, CircleCheck, Clock3, Send, MessageCircle, FilePenLine, CircleAlert, CircleMinus } from "lucide-react";
import { activityText, localMinute, type Recruiter } from "./recruiter";
type Row = Recruiter & {
  id: number;
  url: string;
  title: string;
  company: string;
  salary: string;
  location: string;
  experience: string;
  status: string;
  date: string;
  progress?: string;
  logo?: number;
  authorized?: number;
};
type Page = {
  jobs: Row[];
  count: number;
  size: number;
  page: number;
  counts: Record<string, number>;
  options: { city: string[]; exp: string[] };
  missing: number;
  eligible: number;
};
const initial = {
  folder: "all",
  q: "",
  page: 1,
  size: 20,
  activeFirst: false,
  filters: { progress: "", activity: "默认", location: "", experience: "", detail: "" },
};
const states = [
  "new",
  "draft",
  "queued",
  "sending",
  "review",
  "sent",
  "contacted",
  "applied",
  "replied",
  "rejected",
  "ignored",
];
function RecruiterCell({ row }: { row: Row }) {
  const label = row.activityLabel || "未知";
  const past = label === "未知" && row.observedActivity && row.observedActivity !== "未知";
  const active = label === "在线" || label === "刚刚活跃";
  const observed = row.observedAt ? localMinute(row.observedAt) : "";
  const person = [row.recruiterName, row.recruiterRole].filter(Boolean).join(" · ");
  const hint = [person, activityText(row), observed && "采集于 " + observed].filter(Boolean).join(" · ");
  return (
    <div className="flex w-48 flex-col gap-0.5 whitespace-nowrap" title={hint}>
      <div className="flex items-center gap-2 leading-5">
        <span aria-hidden="true" className={active ? "size-1.5 rounded-full bg-chart-2" :
          label === "未知" ? "size-1.5 rounded-full border border-muted-foreground" :
          "size-1.5 rounded-full bg-muted-foreground"} />
        <span className={label === "未知" ? "text-muted-foreground" : undefined}>
          {past ? "上次" + row.observedActivity : label}
        </span>
        {observed && observed !== "未知" && (
          <span className="text-xs tabular-nums text-muted-foreground">{observed.slice(5)}</span>
        )}
      </div>
      {person && <span className="truncate pl-3.5 text-xs text-muted-foreground">{person}</span>}
    </div>
  );
}

const statusIcons: Record<string, typeof CircleDashed> = {
  new: CircleDashed, draft: FilePenLine, queued: Clock3, sending: Send,
  sent: CircleCheck, contacted: MessageCircle, review: CircleAlert,
  ignored: CircleMinus, applied: CircleCheck,
};

function StatusCell({ row }: { row: Row }) {
  const Icon = row.authorized ? Clock3 : statusIcons[row.status] ?? CircleMinus;
  const tone = row.status === "review" ? "text-destructive" :
    ["sent", "contacted", "applied"].includes(row.status) ? "text-chart-2" :
    row.authorized || row.status === "sending" ? "text-(--field-focus)" : "text-muted-foreground";
  return (
    <div className="flex min-w-24 flex-col gap-0.5 whitespace-nowrap">
      <div className="flex items-center gap-1.5 leading-5">
        <Icon aria-hidden="true" className={"size-3.5 " + tone} />
        <span className={row.status === "review" ? "text-destructive" : undefined}>
          {row.authorized ? "已授权" : phase(row.status)}
        </span>
      </div>
      {row.progress && <span className="pl-5 text-xs text-muted-foreground">{row.progress}</span>}
    </div>
  );
}

const eligible = (r: Row) => r.status === "new" || r.status === "draft";
const logos = new Map<number, Promise<string>>();
function Company({ row }: { row: Row }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, set] = useState("");
  useEffect(() => {
    const id = row.logo;
    if (!id) return;
    let live = true;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      if (!logos.has(id))
        logos.set(
          id,
          call("logo", { id }).catch(() => ""),
        );
      logos.get(id)!.then((v) => {
        if (live) set(v);
        if (!v) setTimeout(() => logos.delete(id), 60000);
      });
    });
    observer.observe(ref.current!);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [row.logo]);
  return (
    <div className="flex items-center gap-2">
      <Avatar ref={ref} size="sm">
        <AvatarImage alt="" src={src || undefined} />
        <AvatarFallback>{Array.from(row.company || "职")[0]}</AvatarFallback>
      </Avatar>
      <span className="max-w-44 truncate" title={row.company}>
        {row.company || "待补全"}
      </span>
    </div>
  );
}
export function Jobs({
  discover,
  toggle,
  onDiscoveryStart,
  active,
  inspect,
}: {
  discover: boolean;
  toggle: (running: boolean) => void;
  onDiscoveryStart: () => void;
  active: boolean;
  inspect: (id: number) => void;
}) {
  const [query, set] = useState(initial);
  const [page, display] = useState<Page>();
  const [error, warn] = useState("");
  const [checked, select] = useState<Set<number>>(new Set());
  const [busy, lock] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  const checkedRef = useRef(checked);
  checkedRef.current = checked;
  const revision = useRef<number | undefined>(undefined);
  function filter(next: Partial<typeof initial>) {
    request.current++;
    set({ ...query, ...next, page: 1 });
    select(new Set());
  }

  useEffect(() => {
    if (!active) return;
    let minute = 0;
    let version: number | undefined;
    let authorized = false;
    let live = true;
    function shortcut(e: KeyboardEvent) {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "k" &&
        !document.querySelector('[role="dialog"]')
      ) {
        e.preventDefault();
        search.current?.focus();
      }
    }
    async function load(force = false) {
      const id = ++request.current;
      try {
        const [next, running] = await Promise.all([call("inbox_version"), call("discovery")]);
        if (!live || id !== request.current) return;
        toggle(running === true);
        if (Math.floor(Date.now() / 60000) === minute && !force && version === next && !authorized) return;
        minute = Math.floor(Date.now() / 60000);
        const data: Page = await call("inbox_page", query);
        if (!live || id !== request.current) return;
        if (data.page !== query.page) {
          set({ ...query, page: data.page });
          return;
        }
        if (checkedRef.current.size && revision.current !== next) {
          const valid = new Set<number>(await call("inbox_ids", { ...query, kind: "eligible" }));
          if (!live || id !== request.current) return;
          select((prev) => new Set([...prev].filter((id) => valid.has(id))));
        }
        revision.current = next;
        authorized = data.jobs.some((j) => j.authorized);
        version = next;
        display(data);
        warn("");
      } catch (e) {
        if (live && id === request.current) warn(String(e));
      }
    }
    const refresh = () => load(true);
    const timer = setTimeout(refresh, 120);
    const poll = setInterval(() => load(), 4000);
    document.addEventListener("keydown", shortcut);
    window.addEventListener("inbox-refresh", refresh);
    return () => {
      live = false;
      clearTimeout(timer);
      clearInterval(poll);
      document.removeEventListener("keydown", shortcut);
      window.removeEventListener("inbox-refresh", refresh);
    };
  }, [active, query]);
  useEffect(() => {
    display(undefined);
    warn("");
    list.current?.scrollTo(0, 0);
  }, [query]);
  async function act(action: () => Promise<void>) {
    lock(true);
    try {
      await action();
    } catch (e) {
      toast.error(String(e));
    } finally {
      lock(false);
    }
  }
  function mark(ids: number[], add: boolean) {
    select((prev) => {
      const next = new Set(prev);
      for (const id of ids) add ? next.add(id) : next.delete(id);
      return next;
    });
  }
  const rows = page?.jobs || [];
  const ids = rows.filter(eligible).map((r) => r.id);
  const columns: ColumnDef<Row>[] = [
    {
      id: "pick",
      header: () => (
        <Checkbox
          aria-label="全选本页"
          disabled={!ids.length || busy}
          checked={
            !!ids.length && ids.every((id) => checked.has(id))
              ? true
              : ids.some((id) => checked.has(id))
                ? "indeterminate"
                : false
          }
          onCheckedChange={(v) => mark(ids, !!v)}
        />
      ),
      cell: ({ row: { original: r } }) => (
        <Checkbox
          aria-label={"选择 " + r.title}
          disabled={busy || !eligible(r)}
          checked={checked.has(r.id)}
          onClick={(e) => e.stopPropagation()}
          onCheckedChange={(v) => mark([r.id], !!v)}
        />
      ),
    },
    {
      accessorKey: "title",
      header: "岗位名称",
      cell: ({ row }) => <JobLink job={row.original} />,
    },
    {
      accessorKey: "company",
      header: "公司",
      cell: ({ row }) => <Company key={row.original.logo} row={row.original} />,
    },
    {
      id: "recruiter",
      header: () => (
        <Button className="-ml-2.5" variant="ghost" size="sm" aria-pressed={query.activeFirst}
          onClick={() => filter({ activeFirst: !query.activeFirst })}>
          招聘者活跃度 {query.activeFirst ? <ArrowDown /> : <ArrowUpDown />}
        </Button>
      ),
      cell: ({ row }) => <RecruiterCell row={row.original} />,
    },
    { accessorKey: "salary", header: "薪资", cell: ({ row }) => salary(row.original.salary) },
    {
      accessorKey: "location",
      header: "城市",
      cell: ({ row }) => row.original.location || "待补全",
    },
    {
      accessorKey: "experience",
      header: "经验",
      cell: ({ row }) => row.original.experience || "待补全",
    },
    {
      accessorKey: "status",
      header: "状态",
      cell: ({ row }) => <StatusCell row={row.original} />,
    },
    { accessorKey: "date", header: "采集时间", cell: ({ row }) => localMinute(row.original.date) },
  ];
  const table = useReactTable({
    data: rows,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (r) => String(r.id),
    manualPagination: true,
    rowCount: page?.count ?? 0,
    state: { pagination: { pageIndex: query.page - 1, pageSize: query.size } },
  });
  const pages = Math.max(1, table.getPageCount());
  function pageLink(n: number) {
    const disabled = !page || n < 1 || n > pages;
    return {
      href: disabled ? undefined : "#page-" + n,
      role: "link",
      "aria-disabled": disabled,
      tabIndex: disabled ? -1 : 0,
      className: "aria-disabled:pointer-events-none aria-disabled:opacity-50",
      onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
        event.preventDefault();
        if (!disabled && n !== query.page) set({ ...query, page: n });
      },
    };
  }
  const choice = (key: keyof typeof query.filters, label: string, values: string[] = []) => (
    <Choice
      label={label}
      value={query.filters[key]}
      options={{
        "": label,
        ...Object.fromEntries([...values, query.filters[key]].filter(Boolean).map((v) => [v, v])),
      }}
      onChange={(v) => filter({ filters: { ...query.filters, [key]: v } })}
    />
  );
  return (
    <main className="flex h-full min-h-0 flex-col gap-4 overflow-hidden p-4 lg:p-6" data-tauri-drag-region>
      <header className="flex flex-wrap items-center gap-3" data-tauri-drag-region>
        <h1 className="text-lg font-semibold">全部岗位</h1>
        <Badge variant="secondary">{page?.count ?? "…"}</Badge>
        <div className="flex-1" data-tauri-drag-region />
        <Batch query={query} count={page?.missing || 0} />
        <Button
          variant="outline"
          disabled={busy}
          onClick={() =>
            act(async () => {
              const running = await call("discovery", { enabled: !discover });
              toggle(running);
              if (running === discover) throw Error(discover ? "停止发现失败" : "未能启动推荐采集");
              if (running) onDiscoveryStart();
            })
          }
        >
          {discover ? <Square data-icon="inline-start" /> : <Compass data-icon="inline-start" />}
          {discover ? "停止发现" : "发现推荐"}
        </Button>

      </header>
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="min-w-44 flex-1">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            ref={search}
            type="search"
            aria-label="搜索岗位"
            placeholder="搜索岗位、公司或标签"
            value={query.q}
            onChange={(e) => filter({ q: e.target.value })}
          />
        </InputGroup>
        <Choice
          label="岗位状态"
          value={query.folder}
          options={{ all: "全部状态", ...Object.fromEntries(states.map((s) => [s, phase(s)])) }}
          onChange={(folder) => filter({ folder, filters: initial.filters })}
        />
        {choice("progress", "沟通进度", ["可继续沟通", "疑似拒绝", "待我回复", "对方已回复", "对方主动联系", "我已发消息", "已读待回复", "超过3天未回复", "已发简历"])}
        {choice("location", "全部城市", page?.options.city)}
        {choice("experience", "全部经验", page?.options.exp)}
        {choice("detail", "岗位详情", ["待补采", "已补齐", "不可访问"])}
        <Choice label="招聘者活跃度" value={query.filters.activity}
          options={{ 默认: query.folder === "all" ? "隐藏超7天未活跃" : "全部活跃度", 全部: "不限活跃度",
            在线: "在线", 刚刚活跃: "刚刚活跃", "1小时内活跃": "1小时内活跃", "24小时内活跃": "24小时内活跃",
            今日活跃: "今日活跃", "3日内活跃": "3日内活跃", "7日内活跃": "7日内活跃",
            超过7天未活跃: "超过7天未活跃", 未知: "未知" }}
          onChange={(activity) => filter({ filters: { ...query.filters, activity } })} />
        <Button
          variant="outline"
          size="icon"
          aria-label="刷新岗位"
          title="刷新岗位"
          onClick={refreshJobs}
        >
          <RefreshCw />
        </Button>
      </div>
      {!!checked.size && (
        <div className="flex flex-wrap items-center gap-2">
          已选 {checked.size} 项
          <Button
            variant="outline"
            size="sm"
            disabled={busy || !page}
            onClick={() =>
              act(async () => {
                const token = request.current;
                const all = await call("inbox_ids", { ...query, kind: "eligible" });
                if (token === request.current) mark(all, true);
              })
            }
          >
            全选可忽略岗位 · {page?.eligible}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => select(new Set())}>
            取消选择
          </Button>
          <Confirm
            title={"忽略 " + checked.size + " 个岗位？"}
            description="可从已忽略列表恢复。"
            action="忽略"
            onConfirm={() =>
              act(async () => {
                const n = await call("ignore_many", { ids: [...checked] });
                select(new Set());
                refreshJobs();
                toast.success("已忽略 " + n + " 个岗位");
              })
            }
          >
            <Button size="sm" disabled={busy}>
              批量忽略
            </Button>
          </Confirm>
        </div>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div ref={list} className="min-h-0 flex-1 overflow-auto rounded-lg border">
        <Table
          containerClassName="h-full overflow-auto"
          className="border-separate border-spacing-0"
          aria-label="全部岗位"
        >
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id}>
                {group.headers.map((h) => (
                  <TableHead key={h.id} className="sticky top-0 z-10 bg-background shadow-[0_1px_0_var(--border)]">
                    {flexRender(h.column.columnDef.header, h.getContext())}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {!page &&
              !error &&
              Array.from({ length: 6 }, (_, i) => (
                <TableRow key={i}>
                  <TableCell colSpan={columns.length}>
                    <Skeleton className="h-8" />
                  </TableCell>
                </TableRow>
              ))}
            {page && !rows.length && (
              <TableRow>
                <TableCell colSpan={columns.length}>
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <Inbox />
                      </EmptyMedia>
                      <EmptyTitle>暂无匹配岗位</EmptyTitle>
                    </EmptyHeader>
                    <Button variant="outline" onClick={() => filter(initial)}>
                      清除筛选
                    </Button>
                  </Empty>
                </TableCell>
              </TableRow>
            )}
            {table.getRowModel().rows.map((r) => (
              <TableRow
                className="cursor-pointer"
                key={r.id}
                data-state={checked.has(r.original.id) ? "selected" : undefined}
                onClick={() => inspect(r.original.id)}
              >
                {r.getVisibleCells().map((cell) => (
                  <TableCell key={cell.id}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-3">
        <span className="mr-auto text-muted-foreground tabular-nums" aria-live="polite">
          {page?.count
            ? (query.page - 1) * query.size +
              1 +
              "–" +
              Math.min(query.page * query.size, page.count) +
              " / " +
              page.count +
              " 条"
            : page
              ? "共 0 条"
              : "…"}
        </span>
        <Choice
          label="每页条数"
          value={String(query.size)}
          options={{ 10: "10 条 / 页", 20: "20 条 / 页", 50: "50 条 / 页", 100: "100 条 / 页" }}
          onChange={(v) => set({ ...query, size: Number(v), page: 1 })}
        />
        <Pagination aria-label="岗位分页" className="mx-0 w-auto max-w-full">
          <PaginationContent className="flex-wrap justify-center">
            <PaginationItem>
              <PaginationPrevious {...pageLink(query.page - 1)} text="上一页" aria-label="上一页" />
            </PaginationItem>
            {pageNumbers(query.page, pages).map((n, i) => (
              <PaginationItem key={n ?? "gap" + i}>
                {n === null ? (
                  <PaginationEllipsis />
                ) : (
                  <PaginationLink
                    {...pageLink(n)}
                    isActive={query.page === n}
                    aria-label={"第 " + n + " 页"}
                  >
                    {n}
                  </PaginationLink>
                )}
              </PaginationItem>
            ))}
            <PaginationItem>
              <PaginationNext {...pageLink(query.page + 1)} text="下一页" aria-label="下一页" />
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      </footer>
    </main>
  );
}
