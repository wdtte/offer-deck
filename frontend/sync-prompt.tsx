import { useState } from "react";
import { CloudDownload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  Popover, PopoverTrigger, PopoverContent, PopoverHeader, PopoverTitle, PopoverDescription,
} from "@/components/ui/popover";
import { call } from "./desktop";

export type SyncStatus = { day: string; added: number; active: boolean };

export function SyncPrompt({ initial }: { initial: SyncStatus }) {
  const [open, show] = useState(true);
  const [busy, lock] = useState(false);
  const [info, update] = useState(initial);
  async function start() {
    if (busy) return;
    lock(true);
    try {
      if (await call("discovery", { enabled: true }) !== true) throw Error("同步未启动，请检查 Connector");
      update({ ...info, active: true });
      show(false);
      toast.success("已启动岗位同步，可在 Connector 查看进度");
    } catch (error) {
      toast.error(String(error));
    } finally {
      lock(false);
    }
  }
  return (
    <Popover open={open} onOpenChange={next => {
      show(next);
      if (next) {
        lock(true);
        call("agent_tool", { name: "sync_status", args: {} })
          .then(update).catch((error: unknown) => toast.error(String(error))).finally(() => lock(false));
      }
    }}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="今日同步状态" title="今日同步状态">
          <CloudDownload />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} collisionPadding={12}
        aria-label="今日岗位同步" onOpenAutoFocus={event => event.preventDefault()}
        onCloseAutoFocus={event => event.preventDefault()} className="max-w-[calc(100vw-24px)] gap-3 p-4 motion-reduce:animate-none">
        <PopoverHeader>
          <PopoverTitle>今日新增 {info.added} 个岗位</PopoverTitle>
          <PopoverDescription>已与本地岗位去重。{info.active ? "正在同步求职意向岗位。" : "现在同步求职意向里的岗位吗？"}</PopoverDescription>
        </PopoverHeader>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => show(false)}>{info.active ? "知道了" : "暂不同步"}</Button>
          {!info.active && <Button size="sm" disabled={busy} onClick={start}>
            {busy ? <Spinner /> : <CloudDownload data-icon="inline-start" />}开始同步
          </Button>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
