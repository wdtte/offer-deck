import { useState, useRef, useEffect } from "react";
import { ExternalLink, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
  DrawerFooter,
} from "@/components/ui/drawer";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { call, openJob, refreshJobs } from "./desktop";
import { phase } from "./agent-actions";

export const salary = (s: string) => (s && !/[\ue000-\uf8ff]/.test(s) ? s : "待补全");
import { localMinute, recruiter, activityWarning, type Recruiter } from "./recruiter";
type Detail = Recruiter & {
  date?: string;
  id: number;
  title: string;
  url: string;
  company: string;
  location: string;
  experience: string;
  salary: string;
  description: string;
  tags: string[];
  status: string;
  body: string;
  confirmed: string;
  result: string;
  authorized: number;
  task: number;
  attachment: string;
  ready: number;
  browserSeen: string;
  resumeSeen: string;
  appSent: string;
  contacted: number | null;
  exchanged?: boolean;
  progress?: string;
  chatTime?: number;
  intent?: string;
  initiator?: string;
  replied?: number;
};
export function JobLink({ job, heading = false }: {
  job: Pick<Detail, "title" | "url">;
  heading?: boolean;
}) {
  if (!job.url) return <>{job.title}</>;
  return (
    <Button asChild variant="link" className={heading
      ? "h-auto max-w-full justify-start px-0 text-left text-base font-semibold whitespace-normal"
      : "max-w-60 px-0"}>
      <a href={job.url} title={job.title} onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void openJob(job.url).catch((error) => toast.error(String(error)));
      }}>
        <span className={heading ? "min-w-0 wrap-anywhere" : "truncate"}>{job.title}</span>
        {heading && <ExternalLink aria-hidden="true" />}
      </a>
    </Button>
  );
}

function communication(row: Detail) {
  if (row.appSent) return "应用已投递 · " + localMinute(row.appSent);
  if (row.resumeSeen) return "已发送简历 · " + localMinute(row.resumeSeen);
  if (row.browserSeen) return "已沟通 · 首次发现于 " + localMinute(row.browserSeen);
  if (row.contacted) return "已沟通";
  return row.contacted === 0 ? "未沟通" : "沟通状态未知";
}

function missing(row: Detail) {
  return (
    !row.description?.trim() ||
    !row.location?.trim() ||
    !row.experience?.trim() ||
    row.experience === "学历不限" ||
    salary(row.salary?.trim()) === "待补全"
  );
}
function JobDescription({ description }: { description: string }) {
  if (!description) return <p className="leading-relaxed">暂无详情</p>;
  return (
    <div className="space-y-3 whitespace-pre-wrap break-words leading-relaxed">
      {description.split(/\r?\n/).filter(Boolean).map((line, index) =>
        /^(岗位职责|任职要求)$/.test(line.trim()) ? (
          <h3 key={index} className="font-semibold text-foreground">
            {line}
          </h3>
        ) : (
          <p key={index}>{line}</p>
        ),
      )}
    </div>
  );
}
async function collect(id: number, stop = () => false) {
  const p = { id, ticket: crypto.randomUUID() };
  await call("prioritize_detail", p);
  const end = Date.now() + 22000;
  while (!stop() && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const result = await call("detail_status", p);
    if (result === "blocked") throw Error("补采已暂停，请查看扩展日志");
    if (result) return result;
  }
  await call("detail_cancel", p);
  if (!stop()) throw Error("未收到补采回执，请检查扩展配对和登录状态");
}
const pendingActivity = new Map<number, Promise<{ detail: Detail; updated: boolean; contactChanged: boolean }>>();

export function refreshRecruiterActivity(id: number) {
  const pending = pendingActivity.get(id);
  if (pending) return pending;
  const request = (async () => {
    const previous: Detail = await call("job_detail", { id });
    const observed = previous.observedAt;
    const result = await collect(id);
    const detail: Detail = await call("job_detail", { id });
    refreshJobs();
    const { recruiterName, recruiterRole, activityLabel, observedAt, contacted, status } = detail;
    window.dispatchEvent(new CustomEvent("job-refreshed", {
      detail: { id, recruiterName, recruiterRole, activityLabel, observedAt, contacted, status },
    }));
    const updated = result === "read" && !!detail.observedAt && detail.observedAt !== observed;
    return { detail, updated, contactChanged: detail.contacted !== previous.contacted || !!detail.exchanged !== !!previous.exchanged };
  })().finally(() => pendingActivity.delete(id));
  pendingActivity.set(id, request);
  return request;
}

export function Batch({ query, count }: { query: object; count: number }) {
  const [open, show] = useState(false);
  const [running, start] = useState(false);
  const [message, set] = useState("");
  const [progress, update] = useState(0);
  const stop = useRef(false);
  async function batch() {
    show(true);
    if (running) return;
    start(true);
    stop.current = false;
    set("查询待补采岗位…");
    update(0);
    try {
      const ids: number[] = await call("inbox_ids", { ...query, kind: "missing" });
      let done = 0;
      for (const id of ids) {
        if (stop.current) break;
        const row = await call("job_detail", { id });
        set([done + 1 + " / " + ids.length, row.company, row.title].join(" · "));
        if (missing(row)) await collect(id, () => stop.current);
        update((++done / ids.length) * 100);
        refreshJobs();
      }
      set(stop.current ? "已停止" : "本轮补采结束");
    } catch (e) {
      set(String(e));
    } finally {
      start(false);
    }
  }
  return (
    <>
      {(count > 0 || running) && (
        <Button variant="outline" onClick={batch}>
          {running ? "补采进度" : "批量补采 · " + count}
        </Button>
      )}
      <Dialog open={open} onOpenChange={show}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>批量补采</DialogTitle>
            <DialogDescription>{message}</DialogDescription>
          </DialogHeader>
          <Progress value={progress} />
          <Button onClick={() => (running ? (stop.current = true) : show(false))}>
            {running ? "停止后续补采" : "完成"}
          </Button>
        </DialogContent>
      </Dialog>
    </>
  );
}
type JobDrawerProps = {
  id: number;
  showApplication: boolean;
  close: () => void;
};

export function JobDrawer({ id, showApplication, close }: JobDrawerProps) {
  const [row, set] = useState<Detail>();
  const [busy, lock] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [activityStatus, setActivityStatus] = useState("");
  const [attempt, retry] = useState(0);
  const loaded = row?.id === id;
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    setRefreshing(true);
    setActivityStatus("正在刷新活跃度和沟通状态");
    refreshRecruiterActivity(id).then(({ detail, updated, contactChanged }) => {
      if (!live) return;
      set(detail);
      setActivityStatus([
        updated ? "活跃度已更新" : "本次未获取到新的活跃度",
        contactChanged ? "沟通状态已更新" : "沟通记录无变化",
      ].filter(Boolean).join(" · "));
    }).catch((error) => {
      if (live) setActivityStatus("刷新失败，" + String(error));
    }).finally(() => {
      if (live) setRefreshing(false);
    });
    return () => { live = false; };
  }, [id, loaded, attempt]);
  const [error, warn] = useState("");
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next: Detail = await call("job_detail", { id });
        if (live) set(next);
      } catch (e) {
        if (live) warn(String(e));
      }
      if (live) timer = setTimeout(load, 4000);
    }
    load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, showApplication]);
  const canIgnore = row && ["new", "draft"].includes(row.status);
  function dismiss() {
    if (!busy) close();
  }
  async function action(op: string) {
    if (!row || busy) return;
    lock(true);
    warn("");
    try {
      if (op === "collect") {
        await collect(id);
        set(await call("job_detail", { id }));
        refreshJobs();
        return;
      }
      await call(op, { id });
      refreshJobs();
      close();
      toast.success("已保存");
    } catch (e) {
      warn(String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <Drawer
      direction="right"
      open
      onOpenChange={(v) => {
        if (!v) dismiss();
      }}
      handleOnly
    >
      <DrawerContent className="data-[vaul-drawer-direction=right]:sm:max-w-xl">
        <DrawerHeader>
          <div className="flex items-center gap-2">
            <DrawerTitle className="min-w-0 flex-1 break-words">
              {row ? <JobLink job={row} heading /> : "岗位详情"}
            </DrawerTitle>
            {canIgnore && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => action("ignore")}>
                忽略
              </Button>
            )}
            {row && <Badge variant="secondary">{phase(row.status)}</Badge>}
            <Button variant="ghost" size="icon" aria-label="关闭岗位详情" onClick={dismiss}>
              <X />
            </Button>
          </div>
          <DrawerDescription>
            {row &&
              [row.company, row.location, row.experience, salary(row.salary)]
                .filter(Boolean)
                .join(" · ")}
          </DrawerDescription>
        </DrawerHeader>
        <Separator />
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {!row && !error && <Spinner className="m-auto" />}
        {row && (
          <>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4">
              <div className="flex items-center gap-2">
                <h2 className="font-medium">岗位详情</h2>
                <div className="flex-1" />
                {missing(row) && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || refreshing}
                    onClick={() => action("collect")}
                  >
                    补采
                  </Button>
                )}
              </div>
              {!!row.tags?.length && (
                <div className="flex flex-wrap gap-1">
                  {row.tags.map((t) => (
                    <Badge variant="outline" key={t}>
                      {t}
                    </Badge>
                  ))}
                </div>
              )}
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 wrap-anywhere">招聘者 · {recruiter(row)}</span>
                  <Button variant="ghost" size="sm" disabled={refreshing || busy}
                    aria-label="刷新招聘者活跃度和沟通状态" onClick={() => retry(n => n + 1)}>
                    {refreshing ? <Spinner /> : <RefreshCw data-icon="inline-start" />}
                    刷新状态
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span>{communication(row)}</span>
                  {row.exchanged && <Badge variant="secondary">有交换</Badge>}
                </div>
                <small className="block text-muted-foreground">
                  {row.progress && <span className="block">
                    {row.initiator === "me" ? "我先打招呼 · " : row.initiator === "boss" ? "对方先联系 · " : ""}
                    {row.progress}{!!row.replied && " · 对方已回复"}
                    {!!row.chatTime && " · 最近消息 " + localMinute(row.chatTime)}
                  </span>}
                  {row.intent && <span className="block">招聘者最近消息 · 本机判断为{row.intent}，请以私信为准</span>}
                  岗位采集于 {localMinute(row.date)}
                  {row.observedAt && " · 活跃度采集于 " + localMinute(row.observedAt)}
                </small>
                <small role="status" className="text-muted-foreground">{activityStatus}</small>
              </div>
              {showApplication && activityWarning(row) && <Alert><AlertDescription>{activityWarning(row)}</AlertDescription></Alert>}
              <JobDescription description={row.description} />
              {row.result && (
                <Alert>
                  <AlertDescription>{row.result}</AlertDescription>
                </Alert>
              )}
            </div>
            <DrawerFooter>
              <div className="flex flex-wrap justify-end gap-2">
                {row.status === "ignored" && (
                  <Button disabled={busy} onClick={() => action("restore")}>
                    恢复
                  </Button>
                )}
                {row.status === "queued" && (
                  <>
                    <Button variant="outline" disabled={busy} onClick={() => action("cancel")}>
                      撤销授权并退回
                    </Button>

                  </>
                )}
                {row.status === "review" && (
                  <>
                    <Button variant="outline" disabled={busy} onClick={() => action("cancel")}>
                      核实未发送，退回草稿
                    </Button>
                    <Button disabled={busy} onClick={() => action("sent")}>
                      核实已发送
                    </Button>
                  </>
                )}
              </div>
            </DrawerFooter>
          </>
        )}

      </DrawerContent>
    </Drawer>
  );
}
