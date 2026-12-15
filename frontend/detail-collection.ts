type Result = "read" | "empty" | "unavailable";
type Status = Result | "blocked" | null | {
  phase: "queued" | "reading" | "done";
  syncing?: boolean;
  result?: Result | "blocked";
  message?: string;
};
type Observer = { progress: (message: string) => void; stopped: () => boolean };
type Request = { observers: Set<Observer>; promise: Promise<Result | undefined> };

export function detailCollector(call: (op: string, p: object) => Promise<any>) {
  const pending = new Map<number, Request>();

  async function run(id: number, observers: Set<Observer>) {
    const p = { id, ticket: crypto.randomUUID() };
    await call("prioritize_detail", p);
    let checkedAt = Date.now();
    let deadline = checkedAt + 90000;
    let reading = false;
    while (true) {
      await new Promise(resolve => setTimeout(resolve, 500));
      if ([...observers].every(o => o.stopped())) {
        pending.delete(id);
        await call("detail_cancel", p);
        return;
      }
      const status: Status = await call("detail_status", { ...p, verbose: true });
      const info = typeof status === "object" ? status : null;
      const result = typeof status === "string" ? status : info?.result;
      if (result === "blocked") throw Error(info?.message || "补采已暂停，请查看 Connector 日志");
      if (result) return result;
      const now = Date.now();
      // A chat scan can hold the workspace longer than the entire pickup budget.
      if (!reading && info?.phase === "queued" && info.syncing) deadline += now - checkedAt;
      checkedAt = now;
      if (!reading && info?.phase === "reading") {
        reading = true;
        deadline = Date.now() + 35000;
      }
      if (Date.now() >= deadline) {
        await call("detail_cancel", p);
        if (reading) throw Error("扩展已接单，但未返回岗位详情，请查看 Connector 日志");
        throw Error(info ? "扩展未接单，请在 Connector 检查连接状态" : "未收到补采结果，请检查扩展版本和连接状态");
      }
      for (const o of observers) {
        if (!o.stopped()) o.progress(reading ? "正在读取岗位详情" :
          info?.syncing ? "正在同步消息，补采排队中" : "等待扩展处理");
      }
    }
  }

  return (id: number, progress = (_: string) => {}, stopped = () => false) => {
    let request = pending.get(id);
    if (!request) {
      const observers = new Set<Observer>();
      const promise = run(id, observers).finally(() => {
        if (pending.get(id)?.promise === promise) pending.delete(id);
      });
      request = { observers, promise };
      pending.set(id, request);
    }
    request.observers.add({ progress, stopped });
    return request.promise;
  };
}
