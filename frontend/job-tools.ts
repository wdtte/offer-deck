export function clip(value: string, limit = 1500) {
  const chars = Array.from(value.slice(0, limit * 2 + 1));
  return chars.length > limit ? chars.slice(0, limit).join("") + "…（已截断）" : value;
}

export function requestedIgnore(text: string) {
  return (
    /忽略|屏蔽/.test(text) &&
    !/(不要|别|不想|取消|撤销|恢复|无需|不再|不用|先不|不需要|已|怎么|如何|为什么|是否).{0,8}(忽略|屏蔽)/.test(
      text,
    )
  );
}

// Explicit, small requests only. The model cannot declare its own scope safe.
export function needsConfirmation(text: string, name: string, args: any, preview: any) {
  if (
    name !== "mark_jobs" ||
    !args.target?.job_ids ||
    args.target.job_ids.length > 20 ||
    preview.changed > 20 ||
    /全部|所有|一切|整批|全选|都|不要|别|不想|无需|取消|是否|怎么|如何|[?？]/.test(text)
  )
    return true;
  if (/不|没|无须|暂停|假如|假设|如果|能否|建议|预览|看看|预计|先查|模拟|测试/.test(text)) return true;
  const verbs: Record<string, RegExp> = {
    ignored: /忽略|屏蔽/,
    candidate: /加入候选|加到候选/,
    applied: /标(?:记)?为?已投/,
    replied: /标(?:记)?为?已回复/,
    rejected: /标(?:记)?为?已拒绝/,
  };
  const match = verbs[args.status];
  if (!match?.test(text)) return true;
  const ids = new Set([...text.matchAll(/(?:#|编号\s*|ID\s*)(\d+)\b/gi)].map((v) => Number(v[1])));
  if (ids.size > 20 || ids.size !== new Set(args.target.job_ids).size) return true;
  return !preview.rows.every((r: { id: number }) => ids.has(r.id));
}

// Avoid sharing local paths, stack traces and authentication details in failure receipts.
export function toolError(message: string) {
  const first = message.split(/[\r\n]/, 1)[0].trim();
  if (
    !first ||
    /(?:authorization|bearer\s|api[_-]?key|https?:\/\/|\/(?:Users|private|var|tmp|home)\/|sk-[\w-]+)/i.test(
      first,
    )
  )
    return "工具执行失败，请在本地查看错误详情，核实执行状态后再操作";
  return clip(first);
}
