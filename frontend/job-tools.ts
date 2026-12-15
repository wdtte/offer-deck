// Only single-purpose count questions bypass the model. Keep compound requests intact.
export function asksActualToday(text: string) {
  const input = text.normalize("NFKC").replace(/[\s?。!？]/g, "");
  return /^(?:请问|查一下|帮我查一下|帮我看看)?(?:我)?(?:今天|今日)(?:我)?(?:实际|一共|总共|已经|主动|已)*(?:投递|投|沟通|打招呼|打了招呼|联系)(?:成功|过|了)*(?:多少|几)(?:个|次|家|份)?(?:岗位|职位|公司|招呼|简历|招聘者|人)?(?:了|呢|呀|啊)?$/.test(input);
}

export function actualTodayReply(data: {
  greetingUsed?: number | null; greetingAt?: string | null;
  completed?: number; failedJobs?: number;
}) {
  if (data.greetingUsed == null) {
    const local = data.completed == null ? "" : "今天 Applyst 投递计划已完成 **" + data.completed + " 个岗位**。";
    const failed = data.failedJobs ? "今天有投递失败记录的岗位共 " + data.failedJobs + " 个。" : "";
    return local + failed + "BOSS 直聘今天的主动沟通总数（含计划外沟通）尚未核实。可在 Connector 查看沟通核对进度和中断原因。";
  }
  const when = data.greetingAt ? "截至北京时间 " + data.greetingAt + "，" : "";
  return when + "今天你在 BOSS 直聘主动沟通了 **" + data.greetingUsed + " 个岗位**，包含计划外的主动沟通。";
}

export function planningRequest(text: string) {
  text = text.replace(/(?:不要|不用|先不|无需|不必)\s*(?:附上?|发送?|带上?|上传|写|生成|使用)?\s*(?:图片简历|简历(?:截图|照片|图片)?|附件|专属招呼|打招呼用语|文案)/g, "");
  return /投递计划|投递排期|安排投递|制定排期|投递.{1,16}的?计划|(?:制定|生成|安排|做).{0,12}岗位.{0,5}投递/.test(text) &&
    !/预览|模拟|先看|仅看|只看|不要|不用|先不|取消|撤销|查看|查询|为什么|如何|怎么|是否|解释|不提交|不保存/.test(text);
}

function readCount(raw: string) {
  if (/^\d+$/.test(raw)) return Number(raw);
  let sum = 0, digit = 0;
  for (const char of raw.replaceAll("两", "二").replaceAll("〇", "零")) {
    const unit = ({ 十: 10, 百: 100, 千: 1000, 万: 10000 } as Record<string, number>)[char];
    if (unit) {
      sum += (digit || 1) * unit;
      digit = 0;
    } else digit = digit * 10 + "零一二三四五六七八九".indexOf(char);
  }
  return sum + digit;
}

export function planRequest(text: string) {
  const input = text.normalize("NFKC").replace(/\s+/g, "")
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/(^|[^零〇一二两三四五六七八九十百千万\d])(?:一|1)(?:个|份)(?!岗位|职位|公司|简历)(?=.{0,15}投递计划)/g, "$1");
  const amount = input.match(/(?:总共|共计|合计|一共|总数|数量)[:为是]?(\d+|[零〇一二两三四五六七八九十百千万]+)/)
    ?? input.match(/(\d+|[零〇一二两三四五六七八九十百千万]+)(?=(?:个|份|家)?(?:岗位|职位|工作机会|公司|简历))/)
    ?? input.match(/(\d+|[零〇一二两三四五六七八九十百千万]+)(?=(?:个|份|家|条|次)(?!星期|月|周|工作日))/)
    ?? input.match(/(?:投递计划|投递|每天投?|每日投?|数量|共计|总共|投)[,:为是]?(\d+|[零〇一二两三四五六七八九十百千万]+)(?=$|[,。!个份家条次])/);
  const count = amount ? readCount(amount[1]) : 30;
  const daily = input.match(/(?:每天|每日|一天)(?:安排|投递|投|做)?(\d+|[零〇一二两三四五六七八九十百千万]+)/);
  const perDay = daily ? readCount(daily[1]) : undefined;
  const scheduled = /明天|明日|后天|下周|本周|周[一二三四五六日天]|星期|下月|\d+月|\d+[./]\d+|\d{4}-\d+-\d+|\d+号/.test(input);
  const paced = /分.{0,4}天|每天|每日|每周|按周|分批/.test(input);
  return { count, scheduled, paced, perDay };
}

export function planRefusal(count: number, occupied = 0, exhausted = false) {
  if (count < 1) return "请指定至少 1 个岗位。";
  if (count > 150) return "每天最多只能投递 150 个岗位。本次请求超过上限，未生成投递计划，请减少数量。";
  if (exhausted) return "平台提示今天的沟通额度已耗尽。每天最多只能投递 150 个岗位，未生成投递计划。";
  if (count + occupied > 150)
    return "每天最多只能投递 150 个岗位。今天还可安排 " + Math.max(0, 150 - occupied) + " 个，本次未生成投递计划。";
  return "";
}

export function planningStep(name: string, args: any) {
  return name === "create_apply_plan" || (name === "mark_jobs" && args.status === "candidate");
}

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
export function failedToolNames(calls: readonly { name: string; error?: string; status?: string }[]) {
  const disabled = new Set<string>();
  const failures = new Map<string, number>();
  for (const call of calls) {
    if (call.error || call.status === "error") {
      const count = (failures.get(call.name) ?? 0) + 1;
      failures.set(call.name, count);
      if (count >= 2) disabled.add(call.name);
    } else if (call.status === "ok" || !call.status) {
      failures.delete(call.name);
    }
  }
  return disabled;
}
