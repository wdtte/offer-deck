import { useEffect, useRef, useState } from "react";
import {
  CircleCheck,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  Copy,
  FileText,
  Globe,
  Link2,
  Plug,
  Puzzle,
  RefreshCw,
  Search,
  Square,
  Unplug,
} from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
} from "@/components/ui/empty";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldTitle,
} from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Separator } from "@/components/ui/separator";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { call, native } from "./desktop";
import { Choice, Confirm } from "./shared";

type Entry = {
  id?: number;
  titles?: string[];
  time: number;
  task: string;
  detail: string;
  level: "info" | "success" | "warning" | "error";
};

type ConnectorEvent = {
  id: number;
  type: "Normal" | "Warning";
  reason: string;
  object: string;
  source: string;
  message: string;
  first: number;
  last: number;
  count: number;
};

type Snapshot = {
  events?: ConnectorEvent[];
  browser: string;
  version?: string;
  connected: boolean;
  pairing?: boolean;
  logs: Entry[];
};

const levels = { "": "全部状态", info: "信息", success: "成功", warning: "提醒", error: "失败" };
const time = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

const stamp = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});

function Events({ entries }: { entries: ConnectorEvent[] }) {
  const [query, search] = useState("");
  const [kind, select] = useState("");
  const rows = entries.filter(e => (!kind || e.type === kind) &&
    [e.object, e.reason, e.message, e.source].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="flex min-w-0 flex-col gap-3" aria-label="同步事件">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="flex items-center gap-2 font-medium">事件 <Badge variant="secondary">{rows.length}</Badge></h2>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <InputGroup className="min-w-32 flex-1 sm:w-56 sm:flex-none">
          <InputGroupAddon><Search /></InputGroupAddon>
          <InputGroupInput type="search" aria-label="搜索事件" placeholder="搜索对象、原因或来源" value={query} onChange={e=>search(e.target.value)} />
        </InputGroup>
        <Choice label="事件类型" value={kind} options={{"":"全部类型",Normal:"正常",Warning:"警告"}} onChange={select} />
      </div>
    </div>
    {rows.length ? <div className="max-h-80 overflow-auto">
      <Table aria-label="同步和扩展事件">
        <TableHeader><TableRow>
          <TableHead>最近发生</TableHead><TableHead>类型</TableHead><TableHead>对象与来源</TableHead>
          <TableHead>原因与说明</TableHead><TableHead className="text-right">次数</TableHead>
        </TableRow></TableHeader>
        <TableBody>{rows.map(e=><TableRow key={e.id}>
          <TableCell className="tabular-nums">{stamp.format(e.last)}
            {e.count>1 && <FieldDescription>首次 {stamp.format(e.first)}</FieldDescription>}
          </TableCell>
          <TableCell><Badge variant={e.type==="Warning"?"destructive":"secondary"}>{e.type==="Warning"?"警告":"正常"}</Badge></TableCell>
          <TableCell>{e.object}<FieldDescription>{e.source}</FieldDescription></TableCell>
          <TableCell className="min-w-40 whitespace-normal">{e.reason}<FieldDescription>{e.message}</FieldDescription></TableCell>
          <TableCell className="text-right tabular-nums">{e.count}</TableCell>
        </TableRow>)}</TableBody>
      </Table>
    </div> : <Empty><EmptyTitle>{entries.length ? "没有匹配的事件" : "暂无同步事件"}</EmptyTitle></Empty>}
  </section>;
}

function WorkLog({ entries }: { entries: Entry[] }) {
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("");
  const needle = query.trim().toLowerCase();
  const rows = entries.filter(
    (row) =>
      (!level || row.level === level) &&
      [row.task, row.detail, time.format(row.time), ...(row.titles ?? [])].some((value) =>
        value.toLowerCase().includes(needle),
      ),
  );
  return (
    <section className="flex min-w-0 flex-col gap-4" aria-label="工作日志">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-medium">
          工作日志 <Badge variant="secondary">{rows.length}</Badge>
        </h2>
        <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
          <InputGroup className="min-w-0 flex-1 sm:w-52 sm:flex-none">
            <InputGroupInput
              type="search"
              aria-label="搜索工作日志"
              placeholder="搜索日志"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
          </InputGroup>
          <Choice label="日志状态" value={level} options={levels} onChange={setLevel} />
        </div>
      </div>
      {rows.length ? (
        <div className="max-h-[45vh] overflow-auto">
        <Table aria-label="扩展工作日志">
          <TableHeader>
            <TableRow>
              <TableHead className="w-24">时间</TableHead>
              <TableHead className="w-20">状态</TableHead>
              <TableHead>任务</TableHead>
              <TableHead className="hidden sm:table-cell">详情</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((entry) => (
              <TableRow key={entry.id ?? entry.time + entry.task}>
                <TableCell
                  className="text-muted-foreground tabular-nums"
                  title={new Date(entry.time).toLocaleString("zh-CN")}
                >
                  {time.format(entry.time)}
                </TableCell>
                <TableCell>
                  <Badge
                    variant={
                      entry.level === "error"
                        ? "destructive"
                        : entry.level === "info"
                          ? "outline"
                          : "secondary"
                    }
                  >
                    {entry.level === "success" && <CircleCheck />}
                    {(entry.level === "warning" || entry.level === "error") && <CircleAlert />}
                    {levels[entry.level]}
                  </Badge>
                </TableCell>
                <TableCell className="whitespace-normal">
                  {entry.titles?.length ? (
                    <Collapsible>
                      <CollapsibleTrigger asChild>
                        <Button variant="ghost" size="sm" className="group">
                          <ChevronRight data-icon="inline-start" className="group-data-[state=open]:rotate-90" />
                          {entry.task}
                        </Button>
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <ol className="flex list-decimal flex-col gap-1 py-2 pl-7 wrap-anywhere">
                          {entry.titles.map((title, i) => <li key={i}>{title}</li>)}
                        </ol>
                      </CollapsibleContent>
                    </Collapsible>
                  ) : entry.task}
                  <FieldDescription className="wrap-anywhere sm:hidden">
                    {entry.detail}
                  </FieldDescription>
                </TableCell>
                <TableCell className="hidden wrap-anywhere whitespace-normal text-muted-foreground sm:table-cell">
                  {entry.detail}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        </div>
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FileText />
            </EmptyMedia>
            <EmptyTitle>{entries.length ? "没有匹配的日志" : "暂无工作日志"}</EmptyTitle>
            {native && <EmptyDescription>连接扩展后，工作记录将显示在这里。</EmptyDescription>}
          </EmptyHeader>
        </Empty>
      )}
    </section>
  );
}

export function Connector({
  discover,
  toggle,
}: {
  discover: boolean;
  toggle: (running: boolean) => void;
}) {
  const [statusError, setStatusError] = useState("");
  const [stopping, setStopping] = useState(false);
  const revision = useRef(0);
  const since = useRef(Date.now());
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const connected = snapshot?.connected;
  const browser = snapshot?.browser;
  const StatusIcon = connected ? Plug : snapshot ? Unplug : CircleHelp;
  async function run(action: "refresh" | "install" | "copy", quiet = false) {
    if (pending.current) return;
    pending.current = true;
    if (!quiet) setBusy(action);
    if (!quiet) setError("");
    try {
      if (action === "copy") {
        const { key } = await call("info");
        if (!key) throw Error();
        await call("copy", { text: key });
        toast.success("配对码已复制");
        return;
      }
      const next: Snapshot = await call(native ? "connector" : "connector_preview", { action });
      setSnapshot(next);
      setError("");
      if (action === "install" && !native) {
        if (!next.connected) throw Error();
        toast.success("模拟配对完成");
      }
    } catch (e) {
      setError(action === "copy" ? "无法复制配对码，请检查桌面应用状态。" : String(e));
      if (action === "refresh") setSnapshot((prev) => prev && { ...prev, connected: false });
    } finally {
      pending.current = false;
      setBusy("");
    }
  }
  async function refresh(quiet = false) {
    void run("refresh", quiet);
    const id = ++revision.current;
    try {
      const running = await call("discovery");
      if (id !== revision.current) return;
      toggle(running);
      setStatusError("");
    } catch (e) {
      if (id === revision.current) setStatusError(String(e));
    }
  }
  async function stop() {
    setStopping(true);
    revision.current++;
    try {
      const running = await call("discovery", { enabled: false });
      toggle(running);
      if (running) throw Error("停止发现失败");
      setStatusError("");
    } catch (e) {
      toast.error(String(e));
    } finally {
      setStopping(false);
    }
  }
  useEffect(() => {
    if (stopping) return;
    void refresh();
    const timer = setInterval(() => void refresh(true), 3000);
    return () => {
      revision.current++;
      clearInterval(timer);
    };
  }, [stopping]);

  const blocked = !discover && snapshot?.logs.find(
    (entry) => entry.time >= since.current && entry.task === "采集停止" &&
      (entry.level === "warning" || entry.level === "error"),
  );
  const running = discover && connected && !statusError && !stopping;

  return (
    <main
      aria-label="Connector"
      className="mx-auto flex w-full max-w-4xl flex-col gap-7 px-4 py-6 sm:px-8"
    >
      <header data-tauri-drag-region className="flex items-center gap-3">
        <h1 className="text-xl font-semibold">Connector</h1>
        {!native && <Badge variant="outline">模拟预览</Badge>}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              className="ml-auto"
              variant="ghost"
              size="icon"
              aria-label="刷新连接状态"
              disabled={!!busy || stopping}
              onClick={() => refresh()}
            >
              {busy === "refresh" ? <Spinner /> : <RefreshCw />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>刷新连接状态</TooltipContent>
        </Tooltip>
      </header>
      <section aria-label="推荐采集" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-medium">推荐采集</h2>
          <Badge variant={blocked || statusError ? "destructive" : "secondary"} role="status">
            {running && <Spinner />}
            {stopping ? "正在停止" : statusError ? "状态未知" : blocked ? "异常停止"
              : !discover ? "已停止" : connected ? "运行中" : "等待扩展连接"}
          </Badge>
          {discover && (
            <Button className="ml-auto" variant="outline" size="sm" disabled={stopping} onClick={stop}>
              <Square data-icon="inline-start" />
              停止发现
            </Button>
          )}
        </div>
        {running && <Progress value={null} aria-label="推荐采集进行中" />}
        {(blocked || statusError) && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{statusError || (blocked && blocked.detail)}</AlertDescription>
          </Alert>
        )}
      </section>
      <Events entries={snapshot?.events ?? []} />
      <WorkLog entries={snapshot?.logs ?? []} />
      <FieldGroup className="gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <Avatar size="lg" className="rounded-lg after:hidden">
            <AvatarImage src="icon.png" alt="" className="rounded-none" />
            <AvatarFallback>A</AvatarFallback>
          </Avatar>
          <FieldContent className="min-w-fit">
            <FieldTitle>Applyst 浏览器扩展</FieldTitle>
            <FieldDescription aria-live="polite" className="flex items-center gap-1.5">
              <StatusIcon className="size-4" />
              {busy === "install"
                ? native
                  ? "正在准备扩展…"
                  : "正在安装并配对…"
                : connected
                  ? "已连接"
                  : snapshot?.pairing
                    ? "等待 Chrome 加载扩展"
                    : snapshot
                      ? "未连接"
                      : "连接状态未知"}
            </FieldDescription>
          </FieldContent>
          {native && !connected && (
            <Button variant="outline" disabled={!!busy} onClick={() => run("copy")}>
              <Copy data-icon="inline-start" />
              复制配对码
            </Button>
          )}
          {!connected && snapshot ? (
            <Confirm
              title={"在 " + (native ? "Google Chrome" : browser) + " 中安装 Applyst？"}
              description={
                native
                  ? "将打开 Chrome 扩展管理页和本机扩展文件夹。请在 Chrome 确认加载，随后自动配对。此操作不会授权投递。"
                  : "模拟浏览器确认。确认后将演示安装扩展与自动配对，不会更改本机浏览器或授权投递。"
              }
              action="确认安装"
              onConfirm={() => run("install")}
            >
              <Button disabled={!!busy}>
                {busy === "install" ? <Spinner /> : <Link2 data-icon="inline-start" />}
                {snapshot.pairing ? "重新准备" : "安装并配对"}
              </Button>
            </Confirm>
          ) : null}
        </div>
        <Separator />
        <Field orientation="horizontal">
          <FieldTitle>
            <Globe className="size-4" />
            默认浏览器
          </FieldTitle>
          <Badge className="ml-auto" variant="outline">
            {browser || "未检测"}
          </Badge>
        </Field>
        <Field orientation="horizontal">
          <FieldTitle>
            <Puzzle className="size-4" />
            扩展版本
          </FieldTitle>
          <Badge className="ml-auto" variant="outline">
            {snapshot?.version || (connected ? "扩展未上报版本" : "等待连接")}
          </Badge>
        </Field>
        {connected && !snapshot?.version && (
          <FieldDescription>
            扩展已连接。请在 Chrome 扩展管理页重新加载最新版 Applyst，等待下次同步。
          </FieldDescription>
        )}
        {native && !connected && (
          <Alert>
            <CircleHelp />
            <AlertDescription>
              {snapshot?.pairing
                ? "在 chrome://extensions 开启开发者模式，点「加载已解压的扩展程序」，选择 Finder 中的 Applyst-extension 文件夹。已加载过该目录可点重新加载。请在 5 分钟内完成。"
                : "支持 Google Chrome。首次安装需在浏览器中确认加载。已有扩展可在弹窗中粘贴配对码。"}
            </AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </FieldGroup>
    </main>
  );
}
