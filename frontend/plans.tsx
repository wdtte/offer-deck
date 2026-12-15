import { useEffect, useState } from "react";
import { CalendarDays, CircleAlert, Clock3, ListChecks, Sparkles } from "lucide-react";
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
  time?: string | null;
  title: string;
  company: string;
  salary: string;
  body: string;
  draft: string;
  ready: number;
  authorized: number;
  status: string;
};

const labels: Record<string, string> = {
  candidate: "待安排",
  planned: "已排期",
  queued: "待投递",
  sending: "投递中",
  review: "待核实",
  sent: "已发送",
  skipped: "已跳过",
  done: "已完成",
};
const groups = {
  "": "全部状态",
  candidate: "待安排",
  planned: "已排期",
  queue: "投递队列",
  closed: "已结束",
};
function group(row: Row) {
  if (["candidate", "planned"].includes(row.status)) return row.status;
  return ["queued", "sending", "review"].includes(row.status) ? "queue" : "closed";
}

function Editor({ row, close }: { row: Row; close: () => void }) {
  const [body, edit] = useState(row.body);
  const [original] = useState(() => row.date || new Date().toLocaleDateString("sv-SE"));
  const [date, schedule] = useState(original);
  const [time, scheduleTime] = useState(row.time || "09:30");
  const [busy, lock] = useState("");
  const [error, warn] = useState("");
  const [discard, ask] = useState(false);
  async function act(op: "plan_save" | "plan_enqueue" | "ai") {
    if (busy) return;
    lock(op);
    warn("");
    try {
      if (op === "ai") {
        edit(await call("ai", { id: row.id, profile: localStorage.profile || "" }));
        return;
      }
      await call(op, {
        id: row.id,
        session: row.session,
        item: row.item,
        date,
        time,
        body: body.trim(),
        expected: {
          title: row.title,
          company: row.company,
          body: row.body,
          draft: row.draft,
          date: row.date,
        },
      });
      refreshJobs();
      close();
      toast.success(op === "plan_save" ? "已保存计划" : "已加入投递队列，尚未授权");
    } catch (e) {
      warn(String(e));
    } finally {
      lock("");
    }
  }
  function dismiss() {
    if (busy) return;
    if (body !== row.body || date !== original) ask(true);
    else close();
  }
  return (
    <Dialog open onOpenChange={(open) => !open && dismiss()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{row.title}</DialogTitle>
          <DialogDescription>
            {[row.company, salary(row.salary), row.source, recruiter(row)].filter(Boolean).join(" · ")}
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
            <FieldDescription>计划将按此日期排序。</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="plan-time">计划时间</FieldLabel>
            <Input
              type="time"
              id="plan-time"
              disabled={!!busy}
              value={time}
              onChange={(e) => scheduleTime(e.target.value)}
            />
            <FieldDescription>精确到分钟。自动打招呼仍在调研，当前不会按此时间发送。</FieldDescription>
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
                ? (activityWarning(row) || "") + "此处仅投递文字。如需附上简历，请在岗位详情中操作。"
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
          <Button
            disabled={!!busy || !date || !body.trim() || !row.ready}
            onClick={() => act("plan_enqueue")}
          >
            加入投递队列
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

export function Plans({ inspect }: { inspect: (id: number) => void }) {
  const [rows, setRows] = useState<Row[]>();
  const [filter, select] = useState("");
  const [editing, edit] = useState<Row>();
  const [error, warn] = useState("");
  useEffect(() => {
    let serial = 0;
    async function load() {
      const current = ++serial;
      try {
        const data = await call("plan_rows");
        if (serial === current) {
          setRows(data);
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
  const visible = rows?.filter((r) => !filter || group(r) === filter);
  return (
    <main aria-label="投递计划" className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-6 sm:px-8">
      <header data-tauri-drag-region className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">投递计划</h1>
        {!native && <Badge variant="outline">模拟预览</Badge>}
        <div className="ml-auto">
          <div className="flex items-center gap-2">
            <Button
              variant={filter === "queue" ? "default" : "outline"}
              size="sm"
              onClick={() => select(filter === "queue" ? "" : "queue")}
            >
              <ListChecks data-icon="inline-start" />
              投递队列
            </Button>
            <Choice label="投递状态" value={filter} onChange={select} options={groups} />
          </div>
        </div>
      </header>
      <Alert>
        <Clock3 />
        <AlertDescription>计划时间精确到分钟；自动打招呼尚未启用，入队后仍需逐岗位核对与授权。</AlertDescription>
      </Alert>
      {error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!visible ? (
        !error && <Spinner />
      ) : !visible.length ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarDays />
            </EmptyMedia>
            <EmptyTitle>{rows?.length ? "没有匹配的岗位" : "暂无投递计划"}</EmptyTitle>
            <EmptyDescription>
              {rows?.length
                ? "切换状态查看其他安排。"
                : "在聊天中把感兴趣的岗位加入候选，即可在这里安排投递。"}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Table aria-label="投递安排">
          <TableHeader>
            <TableRow>
              <TableHead>岗位</TableHead>
              <TableHead className="hidden sm:table-cell">计划时间</TableHead>
              <TableHead className="hidden md:table-cell">打招呼用语</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((r) => (
              <TableRow key={JSON.stringify([r.session, r.id, r.item])}>
                <TableCell className="max-w-56 whitespace-normal">
                  <Button
                    variant="link"
                    className="h-auto max-w-full justify-start p-0"
                    onClick={() => inspect(r.id)}
                  >
                    <span className="truncate">{r.title}</span>
                  </Button>
                  <FieldDescription className="truncate">
                    {[r.company, salary(r.salary), recruiter(r)].filter(Boolean).join(" · ")}
                  </FieldDescription>
                  <FieldDescription className="sm:hidden">{r.date}</FieldDescription>
                </TableCell>
                <TableCell className="hidden max-w-40 sm:table-cell">
                  {r.date || "—"}{r.time ? " · " + r.time : ""}
                  <FieldDescription className="truncate" title={r.source || undefined}>
                    {r.source}
                  </FieldDescription>
                </TableCell>
                <TableCell className="hidden max-w-48 truncate md:table-cell" title={r.body}>
                  {r.body || "未填写"}
                </TableCell>
                <TableCell>
                  <Badge variant={r.status === "review" ? "destructive" : "secondary"}>
                    {r.authorized ? "已授权" : labels[r.status]}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  {["candidate", "planned"].includes(r.status) ? (
                    <Button size="sm" variant="outline" onClick={() => edit(r)}>
                      {r.item ? "编辑计划" : "安排投递"}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant={r.status === "queued" && !r.authorized ? "default" : "outline"}
                      onClick={() => inspect(r.id)}
                    >
                      {r.status === "queued" && !r.authorized
                        ? "核对并投递"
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
      )}
      {editing && <Editor row={editing} close={() => edit(undefined)} />}
    </main>
  );
}
