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
import { Field, FieldLabel, FieldGroup } from "@/components/ui/field";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { call, native, refreshJobs } from "./desktop";
import { phase } from "./agent-actions";
import { Resume } from "./preferences";
import { Confirm } from "./shared";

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
  contacted: number;
};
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
const pendingActivity = new Map<number, Promise<{ detail: Detail; updated: boolean }>>();

export function refreshRecruiterActivity(id: number) {
  const pending = pendingActivity.get(id);
  if (pending) return pending;
  const request = (async () => {
    const previous: Detail = await call("job_detail", { id });
    const observed = previous.observedAt;
    const result = await collect(id);
    const detail: Detail = await call("job_detail", { id });
    refreshJobs();
    const updated = result === "read" && !!detail.observedAt && detail.observedAt !== observed;
    return { detail, updated };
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
  const [body, edit] = useState("");
  const [image, preview] = useState("");
  const [filename, name] = useState("");
  const [attach, include] = useState(false);
  const [checked, check] = useState(false);
  const [busy, lock] = useState(false);
  const [discard, ask] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [activityStatus, setActivityStatus] = useState("");
  const [attempt, retry] = useState(0);
  const loaded = row?.id === id;
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    setRefreshing(true);
    setActivityStatus("正在刷新招聘者活跃度");
    refreshRecruiterActivity(id).then(({ detail, updated }) => {
      if (!live) return;
      set(detail);
      setActivityStatus(updated ? "活跃度已更新" : "本次未获取到新的活跃度");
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
    let snapshot = "";
    async function load() {
      try {
        const next: Detail = await call("job_detail", { id });
        const key = JSON.stringify([
          next.task,
          next.status,
          next.authorized,
          next.confirmed,
          next.attachment,
        ]);
        if (!live) return;
        if (showApplication && snapshot !== key) {
          check(false);
          include(false);
          preview("");
          const resume = next.task
            ? {
                image: next.attachment ? await call("preview", { id: next.task }) : "",
                filename: next.attachment,
              }
            : await call("settings");
          if (!live) return;
          preview(resume.image);
          name(resume.filename);
          if (!snapshot || next.task) edit(next.confirmed ?? next.body ?? "");
          snapshot = key;
        }
        set(next);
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
  const editable = showApplication && canIgnore;
  const canVerify = showApplication && row?.status === "queued" && !row.authorized;
  function dismiss() {
    if (busy) return;
    if (editable && body !== (row.body ?? "")) ask(true);
    else close();
  }
  async function action(op: string) {
    if (!row || busy) return;
    lock(true);
    warn("");
    try {
      if (op === "open") return await call(op, { url: row.url });
      if (op === "collect") {
        await collect(id);
        set(await call("job_detail", { id }));
        refreshJobs();
        return;
      }
      if (op === "authorize") {
        if (!canVerify || !checked || !row.task) return;
        await call(op, { id: row.task });
      } else {
        const p = { id, body: body.trim(), attach };
        if (editable && p.body !== row.body && op !== "save" && (op !== "ignore" || p.body))
          await call("save", p);
        await call(op, p);
      }
      refreshJobs();
      close();
      toast.success(
        op === "confirm"
          ? "已加入待投递，尚未授权"
          : op === "authorize"
            ? "仅已授权该岗位"
            : "已保存",
      );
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
            <DrawerTitle className="min-w-0 flex-1 break-words">{row?.title || "岗位详情"}</DrawerTitle>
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
                    aria-label="刷新招聘者活跃度" onClick={() => retry(n => n + 1)}>
                    {refreshing ? <Spinner /> : <RefreshCw data-icon="inline-start" />}
                    刷新活跃度
                  </Button>
                </div>
                <small className="block text-muted-foreground">
                  岗位采集于 {localMinute(row.date)}
                  {row.observedAt && " · 活跃度采集于 " + localMinute(row.observedAt)}
                </small>
                <small role="status" className="text-muted-foreground">{activityStatus}</small>
              </div>
              {showApplication && activityWarning(row) && <Alert><AlertDescription>{activityWarning(row)}</AlertDescription></Alert>}
              <JobDescription description={row.description} />
              <Separator />
              <p className="text-muted-foreground">
                {row.appSent
                  ? "应用已投递 · " + row.appSent
                  : row.resumeSeen
                    ? "已发送简历 · " + row.resumeSeen
                    : row.browserSeen
                      ? "已沟通 · " + row.browserSeen
                      : row.contacted
                        ? "已沟通"
                        : row.contacted === 0
                          ? "页面显示可发起沟通"
                          : "沟通状态未知"}
              </p>
              {showApplication && (
                <FieldGroup>
                  {(editable || body) && (
                    <Field>
                      <FieldLabel htmlFor="draft">打招呼文案</FieldLabel>
                      <Textarea
                        id="draft"
                        placeholder="写一段自我介绍…"
                        value={body}
                        disabled={busy}
                        readOnly={!editable}
                        onChange={(e) => edit(e.target.value)}
                      />
                    </Field>
                  )}
                  {editable && image && (
                    <Field orientation="horizontal">
                      <Checkbox id="attach" checked={attach} onCheckedChange={(v) => include(!!v)} />
                      <FieldLabel htmlFor="attach">附上图片简历</FieldLabel>
                    </Field>
                  )}
                  {image && (editable || !!row.task) && <Resume image={image} filename={filename} />}
                </FieldGroup>
              )}
              {row.result && (
                <Alert>
                  <AlertDescription>{row.result}</AlertDescription>
                </Alert>
              )}
              {editable && !row.ready && (
                <Alert>
                  <AlertDescription>请先打开原岗位补全招聘者信息。</AlertDescription>
                </Alert>
              )}
              {showApplication && row.status === "queued" && (
                <Alert>
                  <AlertTitle>
                    {row.authorized ? "已授权，等待扩展领取" : "核对本次投递"}
                  </AlertTitle>
                  <AlertDescription>
                    {row.authorized
                      ? "90 秒内未领取将自动失效。"
                      : row.company +
                        " · " +
                        row.title +
                        "，仅发送上方文案" +
                        (image ? "和一张简历长图。" : "，无附件。") +
                        (native ? "点击后扩展会真实发起沟通。" : "当前为模拟预览。")}
                  </AlertDescription>
                </Alert>
              )}
            </div>
            <DrawerFooter>
              {canVerify && (
                <Field orientation="horizontal">
                  <Checkbox
                    id="verify"
                    checked={checked}
                    onCheckedChange={(v) => check(v === true)}
                  />
                  <FieldLabel htmlFor="verify">已核对当前 BOSS 账号，并关闭平台自动招呼</FieldLabel>
                </Field>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                {editable && (
                  <>
                    <Button
                      variant="outline"
                      disabled={busy || !body.trim()}
                      onClick={() => action("save")}
                    >
                      保存草稿
                    </Button>
                    <Button
                      disabled={busy || !body.trim() || !row.ready}
                      onClick={() => action("confirm")}
                    >
                      加入待投递
                    </Button>
                  </>
                )}
                {row.status === "ignored" && (
                  <Button disabled={busy} onClick={() => action("restore")}>
                    恢复
                  </Button>
                )}
                {row.status === "queued" && (
                  <>
                    <Button variant="outline" disabled={busy} onClick={() => action("cancel")}>
                      撤回到草稿
                    </Button>
                    {canVerify && (
                      <Button
                        disabled={
                          busy || !checked || !row.confirmed || !!(row.attachment && !image)
                        }
                        onClick={() => action("authorize")}
                      >
                        正式投递这个岗位
                      </Button>
                    )}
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
        <Confirm
          title="放弃未保存的文案？"
          description="关闭后将丢失本次修改。"
          action="放弃"
          open={discard}
          onOpenChange={ask}
          onConfirm={close}
        />
      </DrawerContent>
    </Drawer>
  );
}
