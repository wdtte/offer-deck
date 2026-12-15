export function localMinute(value?: string | number) {
  if (value == null || value === "") return "未知";
  if (typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value)) return value;
  // SQLite CURRENT_TIMESTAMP is UTC. Activity observations use Unix seconds.
  const date = new Date(typeof value === "number" ? value * 1000
    : /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value) ? value.replace(" ", "T") + "Z" : value);
  if (Number.isNaN(date.getTime())) return "未知";
  const pad = (n: number) => String(n).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) +
    " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

export type Recruiter = {
  recruiterName?: string;
  recruiterRole?: string;
  activityLabel?: string;
  observedActivity?: string;
  observedAt?: number;
};

export function activityText(row: Recruiter) {
  if (row.activityLabel === "未知" && row.observedActivity) return "上次采集时：" + row.observedActivity;
  return row.activityLabel || "未知";
}

export function recruiter(row: Recruiter) {
  return [row.recruiterName, row.recruiterRole, activityText(row)]
    .filter(Boolean).join(" · ");
}

export function activityWarning(row: Recruiter) {
  if (row.activityLabel === "超过7天未活跃") return "招聘者已超过 7 天未活跃，建议优先投递其他匹配岗位。";
  if (!row.activityLabel || row.activityLabel === "未知") return "招聘者活跃度未知，请核对后再投递。";
  if (row.activityLabel === "7日内活跃") return "招聘者仅显示 7 日内活跃，请核对后再投递。";
}
