import { useEffect, useRef, useState } from "react";
import {
  CircleCheck,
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
  Unplug,
} from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
  time: number;
  task: string;
  detail: string;
  level: "info" | "success" | "warning" | "error";
};

type Snapshot = {
  browser: string;
  version?: string;
  connected: boolean;
  logs: Entry[];
};

const levels = { "": "全部状态", info: "信息", success: "成功", warning: "提醒", error: "失败" };
const time = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function WorkLog({ entries }: { entries: Entry[] }) {
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("");
  const needle = query.trim().toLowerCase();
  const rows = entries.filter(
    (row) =>
      (!level || row.level === level) &&
      [row.task, row.detail, time.format(row.time)].some((value) =>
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
            {rows.map((entry, index) => (
              <TableRow key={entry.time + "-" + index}>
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
                  {entry.task}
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
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FileText />
            </EmptyMedia>
            <EmptyTitle>{entries.length ? "没有匹配的日志" : "暂无工作日志"}</EmptyTitle>
            {native && <EmptyDescription>当前版本的补采日志保存在浏览器扩展中。</EmptyDescription>}
          </EmptyHeader>
        </Empty>
      )}
    </section>
  );
}

export function Connector({ active }: { active: boolean }) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const connected = snapshot?.connected;
  const browser = snapshot?.browser;
  const StatusIcon = connected ? Plug : snapshot ? Unplug : CircleHelp;
  async function run(action: "refresh" | "install" | "copy") {
    if (pending.current) return;
    pending.current = true;
    setBusy(action);
    setError("");
    try {
      if (native) {
        if (action !== "copy") return;
        const { key } = await call("info");
        if (!key) throw Error();
        await call("copy", { text: key });
        toast.success("配对码已复制");
        return;
      }
      const next: Snapshot = await call("connector_preview", { action });
      setSnapshot(next);
      if (action === "install") {
        if (!next.connected) throw Error();
        toast.success("模拟配对完成");
      }
    } catch {
      setError(native ? "无法复制配对码，请检查桌面应用状态。" : "未能确认扩展连接，请重试。");
      if (!native) setSnapshot(undefined);
    } finally {
      pending.current = false;
      setBusy("");
    }
  }
  useEffect(() => {
    if (active && !native) void run("refresh");
  }, [active]);

  return (
    <main
      aria-label="Connector"
      className="mx-auto flex w-full max-w-4xl flex-col gap-7 px-4 py-6 sm:px-8"
    >
      <header data-tauri-drag-region className="flex items-center gap-3">
        <h1 className="text-xl font-semibold">Connector</h1>
        {!native && <Badge variant="outline">模拟预览</Badge>}
        {!native && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                className="ml-auto"
                variant="ghost"
                size="icon"
                aria-label="刷新连接状态"
                disabled={!!busy}
                onClick={() => run("refresh")}
              >
                {busy === "refresh" ? <Spinner /> : <RefreshCw />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>刷新连接状态</TooltipContent>
          </Tooltip>
        )}
      </header>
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
                ? "正在安装并配对…"
                : connected
                  ? "已连接"
                  : snapshot
                    ? "未连接"
                    : "连接状态未知"}
            </FieldDescription>
          </FieldContent>
          {native ? (
            <Button disabled={!!busy} onClick={() => run("copy")}>
              <Copy data-icon="inline-start" />
              复制配对码
            </Button>
          ) : !connected && snapshot ? (
            <Confirm
              title={"在 " + browser + " 中安装 Applyst？"}
              description="模拟浏览器确认。确认后将演示安装扩展与自动配对，不会更改本机浏览器或授权投递。"
              action="确认安装"
              onConfirm={() => run("install")}
            >
              <Button disabled={!!busy}>
                {busy === "install" ? <Spinner /> : <Link2 data-icon="inline-start" />}
                安装并配对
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
            {snapshot?.version || (snapshot ? "未安装" : "未知")}
          </Badge>
        </Field>
        {native && (
          <Alert>
            <CircleHelp />
            <AlertDescription>
              当前桌面版仅支持 Chrome 手动加载和配对。连接状态以扩展弹窗为准。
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
      <WorkLog entries={snapshot?.logs ?? []} />
    </main>
  );
}
